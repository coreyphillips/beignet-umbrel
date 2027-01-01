# Taproot Assets

A wallet can create, receive, send and burn [Taproot Assets](https://docs.lightning.engineering/the-lightning-network/taproot-assets): tokens and collectibles that live in ordinary bitcoin transactions. It works on mainnet, testnet (testnet3 and testnet4) and regtest, for Lightning wallets and on-chain only wallets alike, from the **Assets** tab.

A Lightning wallet can also keep an asset in a Lightning channel: open a channel with it, make invoices for it and pay invoices with it. **That needs an engine that can carry asset channels. The library this app bundles needs Beignet 0.47.15 or a later release before 0.48.0 for them, and this app bundles 0.47.15.** On an older engine everything about asset channels stays hidden and nothing puts an asset in a channel. [Assets over Lightning](#assets-over-lightning) describes them.

**Read [Before you use this on mainnet](#before-you-use-this-on-mainnet) first.** The short version: the recovery phrase alone does not bring assets back, none of this code has had an independent security review, and a transfer normally reaches its recipient through a proof server, which has to accept its proof. The public testnet3 server did not when this was tested; such a transfer is finished by handing the proof over as a file (see [Transfers and the public universe servers](#transfers-and-the-public-universe-servers)). An asset channel adds limits of its own, and the first is that no backup brings a channel back (see [Asset channels and backups](#asset-channels-and-backups)).

## What you can do

- **Create.** A normal asset with a supply and up to 12 decimal places, or a collectible (one indivisible unit). Give it a name, optional metadata, and choose whether more of it can be created later. Several assets can share one transaction. The form shows what creating will cost in sats before you confirm.
- **Receive.** Pick an asset you hold, or look one up by its asset ID or group key, and enter an amount. The wallet makes an address for that one payment and shows it as a QR code. The row moves from waiting, to seen on chain, to verified, by itself. **Use each address once:** a second payment to the same address is not credited. An address nobody has paid is checked automatically for seven days; after that its row says so and offers **Check now**.
- **Send.** Paste a Taproot Assets address. The wallet reads it and shows the asset, the amount the address asks for, where the proof will be delivered and the exact fee, and nothing is broadcast until you confirm.
- **Burn.** Destroy an amount of an asset for good. The dialog asks for the amount twice.
- **Hand a proof over as a file.** When a proof server will not carry a transfer's proof, the sender saves it as a file and the recipient imports it. See [Handing a proof over as a file](#handing-a-proof-over-as-a-file).
- **See it all.** Holdings with their bitcoin locked beside them, every mint, receive, send and burn with its progress, and the details of each asset: its ID, metadata, where it was issued, how much this wallet created.

On an engine that can carry asset channels, a Lightning wallet can also:

- **Open an asset channel** with a peer, from the Channels tab. The dialog shows what goes in and what it costs before you confirm.
- **Make a Lightning invoice** for an amount of an asset, under Assets, Receive.
- **Pay a Lightning invoice with an asset**, by pasting it under Assets, Send. What it takes of the asset is shown first, and nothing is paid until you confirm.
- **Close a channel**, together with its peer or alone, and have the asset back on-chain.

An asset address pasted into the ordinary Send tab is recognised and handed to the Assets tab.

### How long things take

An asset is spendable after **6 confirmations** on mainnet and testnet (1 on regtest), about an hour. That is the depth at which the wallet builds and stores the proof, and the depth a received proof must have before it is imported. The progress line under each row counts the confirmations, and it keeps counting if you close the page or the wallet restarts.

An asset channel carries payments once its funding transaction has confirmed. Until then its row reads **opening**.

## How it runs

The protocol is [doberge](https://github.com/coreyphillips/doberge), an open source TypeScript implementation that follows Lightning Labs' `tapd`. It needs the wallet's keys and coins in the same process, so it runs **inside each wallet's daemon**, as a host extension of the engine (the engine's `docs/EXTENSIONS.md`):

```
browser ──> manager ──> /wallets/:id/api/x/assets/*  ──> the wallet's daemon
                                                          ├─ beignet (bitcoin, Lightning)
                                                          └─ assets host (manager/server/assets-host)
                                                               └─ doberge + @doberge/beignet
```

- The manager never loads doberge and never sees a key. It tells a wallet's daemon which module to load (`BEIGNET_EXTENSIONS`) and with which settings, and reverse-proxies the browser to it like every other wallet route, with the wallet's token added server-side.
- The assets host keeps its records in the wallet's own database, beside the channel state, and writes a backup file whenever they change.
- If the host fails to start, the bitcoin wallet runs without it. The Assets tab says what went wrong, and nothing else about the wallet changes.

**Which chain a wallet is on.** A wallet's network is a setting, and the chain it really sees is whatever its Electrum server is on. So when a wallet starts, its assets host asks that server for block 0 and reads the chain off its hash, before it looks at a single asset:

- A **testnet** wallet is on testnet3 or testnet4. The app calls testnet3 `testnet` and asks before it saves a testnet4 server for a wallet, and assets work on both: the host uses the rules and the universe server of the testnet the wallet turns out to be on. The Assets settings say which.
- A wallet that **holds assets stays on the chain they were made on**. Pointed at a server on the other testnet, its Assets tab says so and nothing is checked or spent until the server is changed back. A wallet that holds none follows its server.
- On **every network**, a server that turns out to be on another chain (a mainnet wallet given a testnet server) leaves assets off until that is put right. Asset records checked against the wrong chain would all look spent.
- A server that does not answer is asked again. Until it has answered, nothing is spent.

**Where the code comes from.** doberge is open source. The app takes two tarballs, `doberge` and `@doberge/beignet`, built from one commit of it. They are committed under `vendor/`, with their checksums and the commit they came from (`vendor/doberge.lock.json`), and `scripts/vendor-doberge.sh --verify` builds them again and compares. Both are the 0.2.0 of npm, byte for byte. They hold the compiled library, its type declarations and source maps that name each source file and line, without the text of the sources. The image build checks the checksums and installs them beside the engine in one step, so the adapter and the daemon share a single copy of the engine.

**When the tab appears.** Assets need an engine release that carries the host extension contract. Beignet 0.42.0 is the first; this app bundles 0.47.15. The manager looks at the engine it is bundled with: on an older engine the Assets tab is simply absent and every wallet runs as before. `BEIGNET_ASSETS=off` in the app's environment switches assets off for the whole box.

**When asset channels appear.** They need more than the tab does: an engine whose extension contract hands the assets host the node's channels, and a doberge build that ships its Lightning part. The build under `vendor/` ships it, so the engine is what decides. The manager looks for both in the engine it is bundled with and reports what it found (`assetChannelsAvailable` in `GET /api/config`). Beignet 0.43.0 is the first engine that can carry asset channels, but the engines that the library under `vendor/` accepts run from Beignet 0.47.15 to the last release before 0.48.0, so it needs one of those. This app bundles 0.47.15. On an older engine that reads false and nothing about them is shown. On an engine that can, a wallet has them when it is a Lightning wallet (not on-chain only), its assets are on, and its channel backup is not kept by guardians.

## Where the requests go

Assets add one kind of outside connection: a **universe server**, which is where proofs are left for the recipient of a transfer and fetched by them. An asset address names the server its proof should be delivered to.

| Network | Default universe server | Run by |
| --- | --- | --- |
| mainnet | `universe.lightning.finance` | Lightning Labs |
| testnet, on testnet3 | `testnet.universe.lightning.finance` | Lightning Labs |
| testnet, on testnet4 | `testnet4.universe.lightning.finance` | Lightning Labs |
| regtest | none, unless the operator names one | you |

What that server learns:

- **Which assets this wallet asks about, sends and receives.** A proof names the asset, the amount and the outputs on chain it moved through. Proofs are how the protocol works: whoever holds one can verify it, and a universe holds many.
- **This Umbrel's IP address**, unless the wallet is in Tor mode. A wallet in **Tor mode** reaches its universe server through the app's Tor, and refuses rather than connecting directly if Tor is unavailable. An onion universe address always goes over Tor. This is the same rule the app applies to LNURL.
- When you **create** an asset, its issuance proof is published there so that anyone you send it to can verify it. A universe that refuses the upload does not undo the mint: the asset is yours and the row says the proof is still to be published, with **Try again** beside it. The wallet also keeps trying by itself, less and less often, up to once an hour.
- When you **send**, the transfer's proof is left there for the recipient once the transaction is deep enough. A server that does not answer is tried again after 15 seconds, then twice as long each time, up to every five minutes, and at once when it is seen to be back. A server that answers and refuses the proof is a different thing, and the row says so with the server's own reason: the wallet offers the proof again less and less often, up to once an hour, and **Offer it again now** asks at once.

The wallet's Electrum server sees the transactions that carry assets, as it sees every other transaction of the wallet. They look like ordinary taproot spends on chain.

**Using your own universe server.** Assets, Settings takes a proof courier address (`universerpc://host:10029`) and the web address of the same server's REST gateway (`https://host:8089` on a stock `tapd`). New addresses then name your server. The public server for the network stays known to the wallet, so a payment to an address that names it can still deliver its proof. Web addresses are https only (or an onion), and never an address on your own network, except on regtest.

Addresses are made in the **version 1** format, which is what a universe running stock `tapd` can deliver to. A version 2 address pasted into Send is refused with a note to ask for a version 1 address (doberge issue 46).

## Transfers and the public universe servers

A transfer is complete for its recipient once their wallet holds its proof. A universe server is how the proof usually gets there: the sender's wallet gives it to the server the address names, and the recipient's wallet fetches it. What the default servers did with what this app produced, when it was tested in November 2026:

| Server | Issuance proofs (create) | Transfer proofs (send) |
| --- | --- | --- |
| testnet4, `testnet4.universe.lightning.finance` | accepted | accepted, and delivered to the second wallet |
| testnet3, `testnet.universe.lightning.finance` | accepted | **refused**, with `invalid split commitment proof` |
| mainnet, `universe.lightning.finance` | accepted | accepted, and delivered to the second wallet |
| a local `tapd` on regtest, with the proof rules of mainnet in force | accepted | accepted |

All of these transfers were in the older proof format. Since then mainnet takes only the current one, which this version of the app makes: see [The proof format of today](#the-proof-format-of-today). The public servers have not been tried with it yet.

What is known about the testnet3 refusal:

- It is every transfer, not one: an asset with and without a group, a transaction with ordinary bitcoin change and one whose every output is taproot. Creating an asset there works, and so does a second wallet learning the asset from that server.
- The same proofs pass `tapd`'s own verification, run the way a universe runs it and with the rules of that block height in force, at every release from v0.8.5 to v0.8.8 and on its main branch. A local `tapd` accepts and credits them, and the testnet4 server accepts transfers of the same shape. Field by field they match transfers made by `tapd` that the testnet3 server holds. Nothing in the published code explains the refusal, so the cause is not known.
- The mainnet server took the one transfer tried there, on 18 November 2026, and delivered it to the second wallet: an asset with no group, in a transaction with ordinary bitcoin change. A grouped asset, and a transaction whose every output is taproot, were not tried there.

What a refusal means for you:

- **Creating, holding and burning are not affected.** Your own assets never wait on a universe.
- **A send goes out and confirms, and the recipient's wallet waits for a proof the server does not have.** The amount is not lost: it sits in the recipient's output on chain, the sending wallet keeps the proof (it is in the assets backup) and goes on offering it, and what is left over stays with the sender.
- **The sender can hand the proof over as a file instead**, and the recipient has the asset as soon as they import it. See below. Both transfers the testnet3 server refused were finished this way.
- **Try a small amount first**, on any network, and wait for the recipient to see it.
- **A universe server of your own avoids it.** Both wallets name the same server under Assets, Settings (see [Where the requests go](#where-the-requests-go)): a `tapd` whose universe takes proofs from outside (`tapcli universe federation config global --proof_type issuance --allow_insert true --allow_export true`, and the same for `transfer`). That is the setup every regtest scenario here runs on.

### Handing a proof over as a file

A proof is a file: the asset's whole history, from its creation to the payment. A server is one way to move it. When the server refuses it, or cannot be reached, move it yourself.

1. **The sender saves it.** A send whose proof was not delivered says so in red (refused) or blue (server away) under In progress, with **Save the proof file**. The same button is in the send's details, also after it completes. The file is named `proof-<asset>-<transaction>.assetproof`. It exists once the transaction is 6 blocks deep (1 on regtest).
2. **The sender gives it to the recipient**, any way a file travels. It holds no key and cannot move anything. It does show the asset's history to whoever reads it, as a universe server would.
3. **The recipient imports it.** Assets, Receive, **Import a proof file**, or **Import the proof file** on the receive that is waiting. The asset is in their holdings when the wallet says the proof checks out.
4. **The sender marks it as handed over**, so the send stops reading as waiting. This is the sender's own note and changes nothing else: the wallet cannot know what the recipient did with a file, and it goes on offering the proof to the server from time to time. **Undo** in the send's details takes the mark back.

What the recipient's wallet does with a file, which is what it does with a proof from a server:

- It takes a proof only for a payment **it found on the chain itself, at an address it made**. A file for anything else is refused, and a file imported before the payment is in a block is refused with the reason.
- The proof has to be for that exact output, asset and amount, and **every step of its history is verified against the chain**. A file that fails is dropped, nothing is taken from it, and the wallet goes on asking the proof server as before.
- A proof that names a block the chain does not have, as one does after a reorganisation, is not taken at its word: the wallet reads the block that really holds the transaction from the chain, and verifies the proof against that.
- A file imported before the payment is 6 blocks deep is kept, and used by itself when it is.
- Importing the same file twice changes nothing. A file can be up to 4 MB.

So a file from someone you do not trust can waste a moment and cannot give you a false balance, any more than a dishonest proof server could. What [Before you use this on mainnet](#before-you-use-this-on-mainnet) says about the Electrum server applies to a file exactly as it does to a server's proof.

Both ends need a wallet that can take a file. This app can. Lightning Labs' `tapd` can verify one (`tapcli proofs verify`) and receives proofs through a universe server, so a payment to a `tapd` address still depends on the server that address names.

## The proof format of today

A transfer that divides units, a part for the recipient and the rest back to the sender, carries a proof of how it divided them. The format of that proof has changed. From a block of its own on, each network takes only the current one:

| Network | From block |
| --- | --- |
| mainnet | 978,493 (2 December 2026) |
| testnet3 | 5,360,000 |
| testnet4 | 164,500 |

**This version of the app makes the current format**, at every height. App 0.48.0 and earlier make the older one. A transfer in the older format that confirms in that block or later cannot be proven to anybody: no updated wallet accepts it, `tapd` from v0.8.9 on among them. What confirmed before the block stays good.

**Whoever you send to needs an up-to-date wallet too**: this version of the app, or `tapd` v0.8.9 or later. An older one cannot read the proof yet. It goes on waiting for it, and has the units once it is updated.

What an earlier version of the app can have left in a wallet, and what this one does with it:

- **Units that no wallet accepts.** What the app moved in the older format after that block, the change included, is marked when this version first starts. The asset's page says how much it is and since which block. It is in no balance, and it cannot be sent, burned or put into a channel. The bitcoin output it sits in stays protected, with its 1,000 sats. The rest of the wallet works as before, backups included.
- **Good units that share an output with such units.** A transfer moves everything an output holds, so they cannot be sent yet either. They stay in the balance, and the asset's page says how many they are.
- **A send or a burn that was prepared and is not out.** This version does not send it, and its row says so. If it is still not on the chain six blocks later, it is cancelled and its units are free: do it again. Should it turn up on the chain after that, the wallet goes on with it and its row says what became of the units.
- **A payment to you from somebody who has not updated.** It is not credited, and its row says why. Ask the sender to update their wallet before they send again. What that transfer moved is lost.

### An asset channel from before the update

A channel keeps the format it was opened with. So nothing is sent or received over a channel that an earlier version opened, whatever it still holds, and its card says what to do:

1. **Update the wallet on the other side too.**
2. **Then close the channel together**, from either side. Both sides get their units back, in the current format.
3. Open a new channel to go on.

**Do not force close such a channel while both sides hold units, not after the updates either: the units of both would be lost.** The bitcoin is not lost, but yours comes back in one output with those units, which the app cannot spend yet. The dialog says so and asks first. Where one side holds all the units nothing is divided, and nothing is lost either way.

Until both sides are updated:

- **A close together is refused**, in a sentence, and nothing changes.
- **The other side must not ask for the close before it is updated.** Its wallet gets no answer, and closes by force after about ten blocks.
- **Do it now.** If the other side has asked for the close already, its wallet closes by force after about ten blocks. A wallet also closes by force when the other side has been away for about two weeks.

**Do not close an asset channel with an earlier version of the app, and do not let a close finish there.** From that block on, two sides that are not updated make the close in the older format, and the units of both are lost.

- **If a close is under way and not finished**, update both sides right after each other, and keep both running until it is done. Two updated sides make it in the current format. One that is not finished after about ten blocks is made by force, which loses the units as well.
- The app connects to the other side by itself for this, when it starts and then once a minute, as long as it knows its address. Where it cannot, the channel's card says so, and the Peers tab connects by hand.
- If the closing transaction is already on the chain, nothing can be done about it any more, and the update changes nothing about it.

Three rarer cases:

- A channel whose funding confirmed after the block in the older format has lost its units, however it closes. Its bitcoin is not lost: update the other side and close the channel together.
- A channel that has failed, with units on both sides, has only a force close left, which loses them. They are in no balance any more.
- An open that is not in a block yet can still be taken back, with **Take the funding back** on its row.

**A new channel uses the current format, and both sides have to make it.** With a wallet that is not updated an open is refused before anything moves, and so it is, for now, with every peer that runs [Lightning Labs' daemons](#peers-that-run-lightning-labs-daemons).

## Fees

You choose the fee rate. A send or burn is prepared first, funded and signed but not broadcast, so the fee you confirm is the fee that is paid, to the sat. A prepared transaction that you do not confirm is cancelled after three minutes and holds nothing.

The wallet refuses a fee rate above 500 sat/vB or a fee above 250,000 sats for one asset transaction (`BEIGNET_ASSETS_MAX_FEE_RATE` and `BEIGNET_ASSETS_MAX_FEE_SATS` in the app's environment change the limits).

**There is no fee bumping for asset transactions yet.** An asset transaction that is stuck in the mempool cannot be replaced or pulled along by a child from this app. The row says when a transaction has waited unusually long, and **Broadcast again** puts the same transaction back out. Choose the fee with that in mind, and prefer a quiet mempool for anything you cannot wait for.

**When the network does not take the fee.** A server whose mempool is full takes nothing below a fee of its own. A send or a burn that it refuses at the press is taken back at once: nothing is sent, and the page says to choose a higher fee and send it again. Only one of the two can go through. Should the first turn up in a block after all, it stands under Holdings as sent, and the second is over. One whose bitcoin for the fee is gone at the press is taken back at once as well. One that was out, and that the mempools have dropped since, is sent again on every pass, and its row says so beside **Take it back**, which frees its units and its bitcoin. The button is there as well for one whose bitcoin for the fee is gone later, which cannot go out. A mint is only sent again. While one that was taken back may still go through, another one of that asset can be refused for about an hour, and the page says that it has to wait.

## Bitcoin locked with assets

Every asset sits in a bitcoin output, its **anchor**, worth about 1,000 sats. Those sats are yours and they are not spendable as bitcoin while the asset is there: the wallet keeps them out of its balance and out of coin selection, and shows them on the Overview and in the Assets tab as **locked with assets**. Sending or burning an asset moves or releases them.

**What lies on the units pays for moving them.** The sats on the outputs that a send or a burn spends go to its miner fee and to the 1,000 sats of each new output first. The wallet's own bitcoin pays only what is missing, and what is left over comes back to it. Before the press the page says how much of your bitcoin it takes. That can be nothing: units that came home from a channel closed by force can lie on a lot more than 1,000 sats. One that is short says how much is missing, to the sat.

**Creating an asset and opening a channel need more on hand than they cost.** Such a transaction is built around a working amount, the fee for 2,000 vbytes at the rate you chose, and what is not spent comes straight back as change. At 2 sat/vB that is about 4,300 sats on hand for a transaction that costs about 1,300; at 50 sat/vB it is over 100,000. A wallet that holds the cost but not the working amount is told both figures.

A **lightning-first** wallet moves its on-chain bitcoin into its channel by itself once it holds 25,000 sats or more ([LFBW.md](LFBW.md)). It can receive assets like any other wallet. What an asset transaction takes of its bitcoin can only come from what it keeps on-chain below that amount. An ordinary Lightning wallet or an on-chain only wallet is the easier home for assets.

## Assets over Lightning

Everything in this section needs an engine that can carry asset channels, and the library this app bundles needs Beignet 0.47.15 or a later release before 0.48.0 for them. This app bundles 0.47.15. On an older engine none of it is shown.

An asset channel is a Lightning channel funded with an asset. What moves through it is the asset. Asset channels are listed under **Asset channels** on the Channels tab, apart from the wallet's bitcoin channels, and they are left out of the bitcoin figures there.

The limits, first:

- **Only a Lightning wallet has them.** An on-chain only wallet does not, and neither does a wallet whose channel backup is kept by guardians (see [Asset channels and backups](#asset-channels-and-backups)).
- **The peer has to take asset channels, in [the proof format of today](#the-proof-format-of-today).** Another wallet running this version of the app does. A peer that runs Lightning Labs' daemons, lnd with tapd, does not at the moment: see [Peers that run Lightning Labs' daemons](#peers-that-run-lightning-labs-daemons).
- **A wallet of this app sets no bitcoin price for an asset.** Between two wallets of this app an invoice is for the asset alone and only the channel's peer can pay it. A peer that sets a price, such as lnd with tapd, lets anyone pay an invoice of yours in bitcoin and lets you pay bitcoin invoices with the asset. See [Invoices, payments and prices](#invoices-payments-and-prices).
- **This wallet never forwards a payment for anyone else**, and never sells an asset for bitcoin.
- **A payment goes over the channels of one peer.** What you can send at once is what your channels with one peer can send together: a payment no one channel can carry goes in parts, when its invoice offers that. What you can receive at once is what the best single channel can take, never the sum of several.
- **No backup brings a channel back.** See [Asset channels and backups](#asset-channels-and-backups).

### Opening a channel

**Open asset channel**, on the Channels tab, asks for the asset, the amount, the peer (as `02abc…@host:9735`) and the fee rate of the funding transaction, which starts at the fast rate so the channel does not sit unconfirmed. Before you confirm it shows what the open costs:

| Row | What it is |
| --- | --- |
| Goes into the channel | The amount of the asset, and 100,000 sats of bitcoin with it |
| Starts on the peer's side | A small part of that bitcoin, about 1,700 sats, so the peer can pay you back. The dialog says the figure |
| Miner fee | The fee of the funding transaction, at the rate you chose |
| Total in bitcoin | The 100,000 sats and the miner fee |
| On-chain available | What the wallet has to pay that with |

The bitcoin in the channel stays yours and comes back when the channel is closed, all but the part that starts on the peer's side: that is the peer's. The miner fee is spent.

- **The asset all starts on your side.** You can pay with it as soon as the channel is open, and receive only once some has gone out.
- **The bitcoin has to be on native SegWit addresses.** A wallet that has too little there is refused, with what it has on those addresses, what the open needs and what sits on addresses of other types, which cannot be used for it. Nothing is spent.
- **One asset per channel.** Of an asset that was created in several issuances a channel this wallet opens holds one, so the most a channel can take is the most the wallet holds of a single issuance on-chain. A collectible cannot go into a channel.
- **The peer is asked before anything is funded.** The wallet connects to it and asks whether it takes asset channels, and whether it makes [the proof format of today](#the-proof-format-of-today). If it does not, the wallet says so and what to do, and nothing is opened and nothing is spent.
- **The wallet needs a proof server.** The proofs of the asset are put there before the open, and that is where the peer's wallet checks what it is being handed.
- **Keep bitcoin on-chain beside it.** The dialog says how much, and [Fee coins](#fee-coins) says why.

**A channel a peer opens to you is accepted by itself.** Nobody is asked. It is taken when asset channels are on for the wallet and it has finished starting, when fewer than four channels that peers began are still opening, when the asset is one this wallet knows or one whose issuance its own proof server can show, and when it is not a collectible. Anything else is turned down, and the wallet's log says why. A peer may also fund such a channel with units of up to three issuances of one asset's group. The wallet takes it on the same terms, which each of those issuances has to meet, and lists it under the first of them, with the units of all of them in its figures. Under the two sides, the channel opens to show each issuance by its asset ID, with its units on your side and on the peer's. Where the wallet's node cannot say how an issuance is split between the sides, the line says so and gives what the channel holds of it.

**While it opens.** The channel is listed as **opening**, with "Opening. It can carry payments once its funding transaction has confirmed." That takes three confirmations. A funding transaction that will not confirm can be taken back: **Take the funding back** on the row sends a transaction that spends the same bitcoin back to this wallet at a higher fee, so the funding can never confirm and the asset stays in the wallet. The miner fee comes out of the bitcoin that returns. Most fundings confirm by themselves, and waiting costs nothing.

**An open that was interrupted.** Asking twice never opens two channels: an open carries a key, and the same request answers the same channel, also across a restart. A wallet that stops in the middle of an open carries it on at its next start. An open that ended before any bitcoin or asset left the wallet stays listed for seven days as **not opened**, with the reason, for example "This channel open was interrupted before any bitcoin or asset left the wallet, so nothing was opened and nothing was spent. It can be tried again." There is nothing to close on such a row, and it goes by itself.

### Invoices, payments and prices

**An invoice** is made under Assets, Receive, in the **Lightning invoice** card: pick the asset, type the amount, add a note for the payer if you like. The wallet asks your channel peer, and the invoice is shown as text and a QR code. It names one way to reach you, through that peer, and none of the wallet's bitcoin channels. It offers to be paid in parts, so a payer may split the payment over your channels with that peer, unless one unit at the peer's price is worth at least the bitcoin each part carries over the channel, or those channels cannot hold two payments at once toward you: then a payer pays it in one payment. It holds for as long as the peer keeps its answer for it, an hour at most. Its row says when it was paid and what arrived. A payment in parts reads paid once the first of its parts settles, and what arrived rises as the others settle. What arrives can be under what was invoiced by up to one unit for each part the payment came in, when a payer's price rounds down, and the balance counts what arrived. If the payer takes a payment back on the chain after your wallet revealed its preimage, as can happen when a channel is closed by force with the payment in it, nothing arrives: the invoice reads **lost**, its row says the peer took the payment back before the wallet could claim it, and the balance counts nothing for it.

**A payment** is made under Assets, Send, by pasting a Lightning invoice. The wallet asks your channel peer first and shows what the payment takes of the asset and how long that is held for. Nothing is paid until you confirm, and a payment never takes more of the asset than you were shown. If what you were shown has run out or changed, the wallet says so, nothing is paid, and you are shown the new figure. An invoice this wallet has already paid is refused. A payment whose end is not known yet stays **pending** until the wallet's node says how it ended, also across a restart.

**A payment in parts.** A payment no one channel can carry goes in parts over your channels with one peer, when the invoice offers to be paid in parts: at most eight, as few as the channels allow, and the dialog says how many before you confirm. The parts go under one price from that peer, or under one price for each channel through a peer that prices no more than one of your channels at a time, as Lightning Labs' peers do. Each part carries a little of its channel's bitcoin to the peer, as every payment does, and each is rounded up to whole units, so the figure shown can be up to one unit more for each part than one payment would take. A part is sent once. If one is refused after others went out, no further part is sent, and the payee takes none of them without the rest: they come back when it stops waiting, the payment fails, and nothing is paid. The row of a payment in parts says how many went out.

**Prices.** In an asset channel the peer is the one that can exchange the asset for bitcoin, at a price it quotes each time. **A wallet of this app sets no price.** So between two wallets of this app:

- **No worth in sats and no rate is shown**, on an invoice or on a payment.
- **An invoice is for the asset alone, and only the channel's peer can pay it.** The sats written on such an invoice are not a price.
- **Paying somebody else's bitcoin invoice with an asset needs a peer that sets a price**, and a wallet of this app is not one.

With a peer that does set a price, an invoice shows what the payer is asked for in sats and the rate, and a payment shows what the invoice gets and the price. That path ran on regtest against a peer that runs lnd with tapd: a node with no asset paid an invoice of this wallet in bitcoin and this wallet received the asset, and this wallet paid a bitcoin invoice of that node with the asset, both through the peer. The peer's price decides how much of the asset that is.

- **At most eight unused answers from one peer at a time.** Every invoice you make, and every figure you ask for before paying, is one the peer keeps for you until it is used or runs out. A peer keeps eight for one wallet at once, so no more than eight unpaid asset invoices are open with one peer at a time. The next is refused with "The peer is already keeping as many unused prices for this wallet as it keeps at once, so it gave no new one. Try again in a few minutes."
- **One peer, at most eight parts.** A payment larger than your channels with one peer can send together is refused ("No asset channel of this wallet can send that much."), also when channels with two peers together could, and so is one that would take more than eight parts. A payment larger than one channel can carry is refused when its invoice does not offer to be paid in parts. An invoice for more than one channel can receive is refused the same way.
- **At most eight payments in flight each way in one channel**, each part of a payment in parts counting as one. A ninth is refused before anything is sent, until one of them has ended (`CHANNEL_PAYMENTS_FULL`).
- **A channel can turn a payment down as it is added**, when the peer takes no more payments or no more value at once, or the payment would leave a side below its reserve. Nothing is sent and nothing is paid (`PAYMENT_NOT_ADMITTED`). Pay again in a while.
- **Through a peer that converts for the wallets behind it.** A peer that runs doberge as a primary takes the parts of one payment under one price, at most eight, each valued at what its units are worth at that price, and refuses a part that does not cover what it passes on. A part bound for another wallet behind the same peer also has to pay for the bitcoin it carries on that side, which this wallet cannot see, so such a part can be refused, and the payment then fails with nothing paid.
- **A peer that is away.** A channel whose peer is not connected carries nothing until it is back. Its row says **peer offline**, and an invoice or a payment that would need that channel says who is away, with nothing made and nothing paid.
- **A channel that is reconnecting.** After the wallet or its peer restarts, a channel takes a moment to come back once the peer is connected again. A price or a payment that only such a channel could carry waits up to 5 seconds for it and then goes on. One still reconnecting after that is refused with "The asset channel is reconnecting. Try again in a moment." (`CHANNEL_SETTLING`): nothing is sent, and the same price can be paid a moment later.

### Closing a channel

**Together with the peer.** **Close** on the channel's row. Your side of the asset comes back to this wallet on-chain once the closing transaction confirms. The bitcoin on your side goes straight back to the on-chain balance, all but the 1,000 sats that stay locked with the asset, as with any asset the wallet holds. A channel is closed together only while its peer is connected. With the peer away the close is refused, and the dialog says so before you try.

**Alone, a force close.** It does not ask the peer. It is for a peer that has stopped answering, and for nothing else. It is not for a channel that an earlier version of the app opened, which would lose the units of both sides: see [An asset channel from before the update](#an-asset-channel-from-before-the-update). Your side of the asset comes back only after the channel's safety delay, 144 blocks or about a day between two wallets of this app, and the transaction costs more in miner fees than an agreed close. **The bitcoin on your side comes back with the asset, on the same output, and stays locked with it**: it does not return to the on-chain balance by itself. The next time that asset is sent or burned, the transaction that does it returns the bitcoin to the on-chain balance as change, all but the usual 1,000 sats. The row reads **closing** while the delay runs, with the block after which what is in the channel comes back, and **force closed** once it is over. The wallet brings what is yours home by itself when the delay has passed, and it has to be running to do that. If the assets of a closed channel are not back yet, the Channels tab says "The assets of a closed channel have not come back on-chain yet. The wallet keeps trying, and its log says why." That is a wait, not a loss.

What a row offers, by what it reads:

| The row reads | What it means | What you can do |
| --- | --- | --- |
| any of what follows, with a note about the older proof format | An earlier version of the app opened it. It carries nothing any more | What the note says, and not what stands below. A close under way must not simply be waited for: [An asset channel from before the update](#an-asset-channel-from-before-the-update) |
| opening | The funding transaction has not confirmed | Wait, or take the funding back |
| open | It carries payments | Invoice, pay, close |
| open, peer offline | The peer is not connected, so the channel carries nothing until it is back | Wait, or force close if the peer is gone for good |
| failed | The wallet's node gave the channel up. It carries nothing | Force close. It can no longer be closed together with its peer |
| closing | A close is under way | Wait |
| closed, force closed | Over. The row stays for a while and then goes | Nothing |
| not opened | An open that ended before anything left the wallet | Nothing. The open can be tried again |
| not held here | On the wallet's record, and its node does not hold it: what a restore from a backup leaves | See [Asset channels and backups](#asset-channels-and-backups) |

### The bitcoin in an asset channel

Opening a channel takes 100,000 sats and the miner fee out of the wallet's on-chain balance. **While the channel is there, the bitcoin on your side of it is in neither the on-chain balance, nor the Lightning balance, nor the total**: it cannot be spent as bitcoin and it is not sent over Lightning. The dashboard shows it on a line of its own, the way it shows sats locked with assets:

- **On the Overview**, under the Lightning figure: **in asset channels**, which comes home when the channel closes, and while a channel is closing, **on their way home from a closing asset channel**.
- **In the wallet list**, after the wallet's figures, in the same words.
- **On each channel's row**, as **Bitcoin in the channel**: the whole of the channel's bitcoin, your side and the peer's; and as **Your bitcoin in it**: your side, which comes home when the channel closes.

A channel that is closing stays on the second line until its close is over, which after a force close is the whole of the safety delay. Then the line is gone. After a close together with the peer the bitcoin is back in the on-chain balance. After a force close it sits on the output the asset came back on and is counted under [Bitcoin locked with assets](#bitcoin-locked-with-assets) until that asset is next sent or burned. The wallet's figure for it is the real one, and so is the figure on that asset's own page, read from the proofs of the outputs that hold the asset.

**An ordinary payment can come in over an asset channel.** A wallet that has an ordinary channel and an asset channel with the same peer that runs Lightning Labs' daemons can be paid a bitcoin invoice over either: the peer's lnd sends a payment over any of its channels to the wallet that can carry it. The wallet takes one that comes in over the asset channel as it takes any payment of its invoice: the invoice reads paid, and its bitcoin joins your side of that channel, on the lines above and not in the Lightning balance. No units move. That bitcoin leaves the channel as the bitcoin your own asset payments over it carry, or comes home when the channel closes; after a close by force it stays with the asset on the output the asset comes back on, as said above. A payment to a hold invoice that comes in over an asset channel is refused, and the payer's payment fails, since the wallet would keep it on the channel while it is held. Each such payment also spends the peer's bitcoin on that channel, which is what carries asset payments to you: after many, the wallet refuses an asset invoice the peer's side can no longer carry, as said below.

**Each payment moves a little of the channel's bitcoin with it.** A payment over an asset channel carries 355 sats of the channel's bitcoin from the payer's side to the payee's, and they stay there. A side that has paid many times without being paid can run out of bitcoin to carry the next payment while it still has units of the asset. The side that did not open the channel starts with what the opener pushed to it. A wallet of this app pushes about 1,700 sats, of which 1,000 have to stay on that side, so it can pay once before it has been paid itself. A peer that runs Lightning Labs' daemons pushes nothing unless its operator asks: see [Peers that run Lightning Labs' daemons](#peers-that-run-lightning-labs-daemons). The wallet refuses a payment its side cannot carry, and an invoice the peer's side cannot carry, before anything is sent, and one payment the other way makes it possible again.

### Fee coins

A payment that is in flight when a channel goes on chain is claimed with an on-chain transaction of its own, and that transaction pays its miner fee from the wallet's ordinary bitcoin: from a small confirmed coin the wallet sets aside for it, a **fee coin**. Preparing fee coins takes a confirmed coin of the wallet's own, and a block.

**When they are made, and when they come back.** The wallet makes fee coins when a channel goes on chain with a payment in flight, by splitting a confirmed coin of its own into four. A claim takes what it needs, and the rest stay frozen while a channel could still need them. Once the wallet has no asset channel open or opening and nothing of a closed one is left to resolve, its node hands the fee coins it still holds back to its spendable bitcoin. An output counts as settled for good 100 blocks after the transaction that spent it confirms, so they come back about 100 blocks after the last claim: about 17 hours on mainnet. A channel that needs fee coins later makes new ones.

**So a wallet with an asset channel should keep some confirmed bitcoin on-chain.** The open dialog says how much, beside what the open itself takes. What the Channels tab says when something is short:

- **No confirmed coin large enough**, on a wallet with a channel: "Keep at least N sats of confirmed bitcoin on-chain in this wallet. A payment caught in an asset channel that has to be closed without the peer is claimed with an on-chain transaction, and its miner fee comes from the wallet's own bitcoin. The wallet has no confirmed coin large enough for that now, so such a claim could come too late."
- **The budget is used up**: "The budget this app sets for the miner fees of asset channels is used up, so nothing was done. Nothing was lost: the channels and what is in them are as they were."
- **The wallet's node did not take the fee settings**: no new asset channel is opened, the channels there already are keep working, and the wallet's log says what the node refused. This one is for whoever runs the box.

The limits this app gives the wallet's node for those fees:

| | mainnet | testnet | regtest |
| --- | --- | --- | --- |
| One claim, at most | 25,000 sats | 10,000 sats | 10,000 sats |
| One preparation of fee coins (four at a time), at most | 10,000 sats, at 10 sat/vB | 10,000 sats, at 1 sat/vB | 10,000 sats, at 1 sat/vB |
| All of them together | 2,500,000 sats | 1,000,000 sats | 100,000,000 sats |

The first two never pass the wallet's ceiling for one asset transaction (`BEIGNET_ASSETS_MAX_FEE_SATS`, see [Fees](#fees)). The app has no setting of its own for the rest. The total is a budget for the wallet's whole life. What claims and preparations of fee coins have spent is never given back, and a claim that is under way holds back up to its limit of the budget until it is over.

### Peers that run Lightning Labs' daemons

**Not supported at the moment on mainnet and the testnets.** A channel needs [the proof format of today](#the-proof-format-of-today) on both sides. Such a peer makes it from tapd v0.8.9 on, and a channel with one of those has not been run with this app yet. So an open is refused before anything moves, from either side and whatever the peer's version. A channel with such a peer that an earlier version of the app opened is closed as [An asset channel from before the update](#an-asset-channel-from-before-the-update) says.

What follows is what app 0.48.0 and earlier did with such a peer, in the older format. It still holds on a regtest chain that keeps that format.

A peer that runs lnd with tapd, Lightning Labs' daemons, takes an asset channel from this wallet, and can open one to it. It ran on regtest through this app against two builds with no patch: Lightning Terminal (`litd`) v0.17.11, the release of 11 November 2026, which bundles lnd v0.21.8-beta and taproot-assets v0.8.8; and `tapd-integrated` built from taproot-assets `0ab6c01c`, a newer commit of its main line. Against each: the open, a payment each way, both sides restarted, the payments through the peer to and from a node with no asset, a close together, a close by force from each side, and every share that came home checked by `tapd`. What differs from a channel between two wallets of this app:

- **The channel is one tapd can sign.** Such a peer offers none of this engine's fixed HTLC outputs, so the channel's payments are signed the way tapd signs them, and both sides wait the same delay after a close by force: 144 blocks with the peer as tested.
- **The peer sets the price.** It quotes the price of an invoice and of a payment, and the dashboard shows it. It also judges the price this wallet gives: tapd refuses one further from its own than its tolerance, 5% unless its operator set another. This wallet prices one unit of an asset at one sat, so a peer whose price is further from that cannot make an invoice for this wallet to pay. An invoice of yours, and your payment of a bitcoin invoice, are not affected.
- **What it sends with a payment it passes on.** A payment that reaches you through such a peer from a node with no asset carries 354 sats of the peer's bitcoin with the units, whatever it is worth, so your side of the channel gains 354 sats each time. The peer needs only those 354 sats spendable on its side: with 1,063 spendable after an open from this wallet, it passed on two payments worth 2,476 sats each. It refuses a payment worth less than its 354 sats and its fee, so an invoice of yours worth under about 355 sats cannot be paid to you that way. It also makes no asset invoice of its own for fewer units than 354 sats buy at its price, so a payment of yours to it is at least that many units.
- **A payment with too little bitcoin is refused, and the channel kept.** When tapd prices a payment itself, it sends the units with 354 sats of its own bitcoin, the channel's dust limit. A payment made with tapd's `SendPayment` and first-hop records its caller built carries the invoice's own worth instead, and under 354 sats no commitment can hold it. This wallet refuses such a payment: it warns the peer, drops the connection and dials the peer again. While the payer keeps trying it is refused each time, and the wallet waits longer before each new dial, up to about six minutes. Once the payer stops, the channel is back at the wallet's next dial. Beignet 0.43.4 and earlier closed the channel by force over it.
- **It may send an ordinary payment over the asset channel.** When the wallet also has an ordinary channel with the peer, the peer's lnd sends a bitcoin payment to the wallet over whichever of the two can carry it. One that comes in over the asset channel is taken, and its bitcoin stays on your side of that channel until it leaves with your asset payments or the channel closes (see [The bitcoin in an asset channel](#the-bitcoin-in-an-asset-channel)). One for a hold invoice is refused there.
- **It invoices over a new channel after six blocks.** It can make an invoice over the channel only once this wallet's terms for the channel reach it, which this wallet sends once the funding is six blocks deep.
- **A channel it opens to you.** Such a peer opens one with tapd's `FundChannel` (`litcli ln fundchannel` on Lightning Terminal): 100,000 sats of its own, the asset on its side, and 144 blocks on both sides. This wallet takes it by itself, as [Opening a channel](#opening-a-channel) says. Before it answers, this wallet traces every unit of the funding back to its issuance on its own proof server, so the peer can fund a channel only from units whose whole history that server holds: units this wallet sent it, for instance.
- **Your side of a channel it opened starts with the bitcoin it pushed, and none by default.** That side has to keep 1,062 sats, and each payment out carries 355. So with nothing pushed you can receive at once, but pay only after about five payments have come in, each bringing 354 sats of the peer's, as said above. Until then a payment is refused before anything is sent. A peer that pushes bitcoin at the open leaves you able to pay as soon as you hold units.
- **Your invoice names the peer's terms.** The hint in an asset invoice of yours names the channel's peer with the fee and the CLTV delta that peer set for the channel, as tapd's own asset invoices do, the delta never under 40. Where the wallet does not hold the peer's terms for the channel, as for a channel the peer opened to you, the hint names lnd's default terms instead: 1,000 msat, 1 ppm and a delta of 80, which such a peer keeps unless its operator changes them. A payer that splits a payment needs them: the peer refuses a part sent on lower terms, and the payment fails with it. A peer that charges less keeps the difference, at most about a sat and a millionth of the amount for each part.
- **It prices a payment of yours only up to your largest channel with it.** Such a peer gives a price for no more than your side of your largest single asset channel with it holds, whatever your other channels with it hold. A payment worth more goes in parts, as [Invoices, payments and prices](#invoices-payments-and-prices) says: the wallet asks the peer for the whole first, and when the peer refuses it for its size, asks one price for each channel the parts go over, each for that channel's share. A payment worth more than your channels with it can carry between them is refused with "The channel's peer would not price that much at once, so nothing was done. A smaller amount may be priced." (`PEER_GAVE_NO_PRICE`), or as one larger than the channels can send.
- **Lightning Terminal does not say how it derives a channel's first commitment.** Each side builds the first commitment of an asset channel from the channel's settings. Newer tapd says it uses the negotiated settings, as this wallet does. Lightning Terminal v0.17.11 says nothing, though it uses them too. This wallet takes any peer that says nothing to use them. A peer that builds it another way, as tapd on lnd v0.21.3 or older does, signs a different first commitment, and the open fails at that signature before anything is funded. With Lightning Terminal v0.17.5-alpha, which bundles lnd v0.21.3-beta, the wallet's node refuses the peer's signature, and the wallet says "This channel open ended before the peer's signature for it was taken, and before any bitcoin or asset left the wallet, so nothing was opened and nothing was spent." It goes on to name such a peer as the likely cause. That peer's lnd still lists the channel as pending for up to 2016 blocks, with no funding transaction behind it and none of its funds in it.

Lightning Terminal v0.17.10, which bundles lnd v0.21.6-beta and the same taproot-assets v0.8.8 as v0.17.11, took every step listed above, as v0.17.11 did. Umbrel's Lightning Terminal app ships v0.17.11.

Not run with such a peer: a payment in flight that goes to the chain, a payment in parts over more than two channels, a Lightning Terminal between v0.17.6 and v0.17.8, testnet and mainnet.

## Backup and recovery

**A recovery phrase alone does not restore assets.** The phrase recreates the keys. What makes an output an asset is its proof, which exists nowhere on chain, and the wallet finds its assets through records only it holds.

What does restore them is the app backup:

- The assets host writes `wallets/<id>/assets/backup.json` whenever the wallet's assets change. It holds the records, the proofs and the key counters, never a private key, and is only useful together with the wallet's seed.
- **Settings, Back up all wallets** puts that file in the archive with the seed. See [BACKUP.md](BACKUP.md).
- Restoring the archive puts the file where the host looks on the wallet's first start, and the host imports it, checks every anchor against the chain, and carries on.
- The file is tied to its wallet and its chain. It is refused by a wallet with another recovery phrase, on another network, or on the other testnet: assets made on testnet3 do not exist on testnet4.

So: **back up the box again after you create or receive an asset.** Settings, Backups marks a wallet whose assets changed since the last archive, the same way it marks an edited one, and the Assets tab offers **Back up now** when that is so. Settings and the wallet list also name a wallet whose assets the last archive could not carry, and why: the wallet was not running to write its file, or the file is too large for an archive (see [BACKUP.md](BACKUP.md#knowing-when-to-back-up-again)).

Channel backup, guardians and peer storage do not cover assets. A wallet moved to another machine by its phrase alone will show its bitcoin and none of its assets, and the bitcoin in the anchors will not appear either until the assets backup is imported.

Deleting a wallet takes its assets out of the app, and erasing its data deletes their records. The dialog says so when the wallet holds any, and whether the last backup has them.

### Asset channels and backups

**No backup brings an asset channel back.** A channel is held by the wallet's node on this machine, and its state changes with every payment. What the box backup carries of asset channels is the record around them: which channels there were, where their payouts go, the proofs of what funded them, and each close the wallet saw. It does not carry the channels themselves, the answers a peer gave about a price, or the invoices made.

So a wallet restored from the box backup:

- **Keeps what it had on-chain**, as above.
- **Lists each channel that was open as *not held here***, with the last balance it knew, and says: "An asset channel is on record that the wallet's node does not hold, as happens after a restore from a backup. It cannot be used or closed from this wallet, and its balance is the last one known. This wallet cannot bring the assets in it back by itself."
- **Cannot invoice, pay or close through that channel.** A close of it is refused in a sentence.
- **The peer still holds the channel and can close it.** That brings the peer's side home. **For your own side the app can do nothing today**: it says so in the words above and offers nothing more. Count the asset and the bitcoin on your side of an open channel as covered by no backup.

**Never put back an old copy of a wallet's data.** A copy of the wallet's data taken before its channel's last payment, put back by hand or with a backup of the whole machine, holds an old state of the channel. If the wallet then closes the channel, it publishes that old state, and the peer takes everything in the channel with the penalty. This was run on regtest (see [How this was verified](#how-this-was-verified)).

**A backup is never restored over a channel.** Importing an assets backup into a wallet that has an asset channel which is not over is refused: "This wallet has an asset channel, and a backup is never restored over one. Close its asset channels first." What the file says the wallet holds on-chain is from before the channel, and the two would not agree. A wallet that already has channel records of its own keeps them, and the file's are left out.

**Restoring channel state from a peer's checkpoint.** The channel backup for bitcoin channels ([CHANNEL-BACKUP.md](CHANNEL-BACKUP.md)) restores channel state from a checkpoint a peer kept. It does not bring asset channels back:

- **A checkpoint that holds an asset channel is refused**, with nothing restored and nothing written, and the card lists the asset channels it holds.
- **The way round is confirmed by typing.** The restore can be run without them: type `leave them out`. The bitcoin channels then come back, held as that card explains, and payments and invoices are kept. The asset channels do not come back: the wallet then has no record of them and cannot bring the assets in them back by itself. The peer of each can still close its channel.
- **Payments that can no longer be followed.** The result counts the payments that were under way on the channels left out. Each stays pending for good: it is not counted as paid or as failed, and it cannot be cancelled or tried again from there.
- **The automatic apply says the same.** A wallet that applies a returned checkpoint by itself does not apply one that holds an asset channel. Nothing is changed, the checkpoint still waits, and the same card lists the channels and offers the restore without them.
- **A backup that carried no state for an asset channel** skips it, and the result lists what was skipped in the same words: no record, nothing the wallet can bring back by itself, and a peer that can still close.

**An older version of the app's engine does not run asset channels.** A wallet's node from before asset channels, started over a wallet that has one, skips that channel, starts, runs its bitcoin channels, and leaves the asset channel stored as it was. Until a version that knows asset channels is back, nothing answers the channel's peer, claims a payment before its deadline, or punishes a cheating close. So a box is never taken back to an older release while a wallet on it has an asset channel that is not over.

**Guardians and asset channels do not go together.** A channel backup kept by guardians does not cover asset channels.

- A wallet on a guardian backup has no asset channels, and nothing about them is shown.
- A wallet with an asset channel that is not over cannot be moved to a guardian backup, made on-chain only, or have its assets turned off. The change is refused until the channel is closed on the Channels tab and its assets are back on-chain.
- A wallet that has both all the same is not started, and nothing is sent to the guardians. The wallet list says why and what to do: take it off the guardian backup, start it, and close the channel.

## Before you use this on mainnet

Mainnet is on by default, with no extra step. That is a choice for convenience, not a statement about maturity. Know these first:

1. **No independent security review.** Neither doberge nor the path the engine loads it through has been audited. `tapd` itself is described by its authors as alpha software. A bug can lose assets, and the bitcoin anchoring them.
2. **The phrase is not enough.** See above. Without the app backup, lost data means lost assets.
3. **No fee bumping.** See [Fees](#fees).
4. **You depend on a universe server, and it has to accept the proof.** A recipient needs the proof to credit a transfer. If the server is down, a send's proof delivery waits and is retried, and a receive waits. If the server refuses the proof, the recipient's wallet does not get it from there, and the public testnet3 server refused every transfer proof from this app when it was tested. The mainnet server took the one transfer proof it was given, before the proof format changed. The way through is to [hand the proof over as a file](#handing-a-proof-over-as-a-file), which needs the recipient to be someone you can send a file to, using a wallet that can import one. Read [Transfers and the public universe servers](#transfers-and-the-public-universe-servers) and send a small amount first.
5. **Your Electrum server is trusted more than usual.** It tells the wallet which block is at which height and whether an anchor is unspent. The wallet checks each proof's merkle path and header, not proof of work. A dishonest server working with a dishonest sender could make the wallet accept a proof that is not on the real chain. Use an Electrum server you run.
6. **A name is not an identity.** Anyone can create an asset called USDT. An asset is identified by its ID (or group key), which is what the coloured avatar is drawn from, and the Send and Receive forms show it. Check the ID with whoever issued the asset.
7. **Privacy.** A universe server is public by design, and proofs carry an asset's history.

With an asset channel, also:

8. **No independent review of any of it.** Item 1 covers asset channels too: doberge's channel code, the engine's part and this app's. They have been run on regtest, on testnet4, and once, small, on mainnet (see [How this was verified](#how-this-was-verified)).
9. **A wallet with a channel has to come online regularly**, as with any Lightning channel. What is yours in a channel that goes on chain is claimed by your own wallet, and only while it runs. There is no remote watchtower for asset channels.
10. **Keep confirmed bitcoin on-chain for fees.** See [Fee coins](#fee-coins).
11. **Back up the box after you open a channel, and know what a backup does not bring back.** It does not bring back the channel, and the app cannot bring back your side of one its node no longer holds. See [Asset channels and backups](#asset-channels-and-backups).
12. **Do not downgrade the app with a channel open.** An engine release from before asset channels (older than Beignet 0.43.0) starts the wallet without the channel: it neither runs nor watches it, so nothing answers the peer, enforces a payment's deadline or answers an old state the peer publishes. The channel is whole again once the newer engine is back, but it is unprotected in between. Close every asset channel and wait for the assets to be back on-chain first.
13. **Going back to app 0.43.0 or earlier with an asset channel open**, whose library neither takes nor sends a payment in parts: first stop paying with assets and wait until no payment of yours is pending, and until every invoice of yours that offered to be paid in parts has expired, since the older library turns back the parts of such an invoice. An invoice that read lost stays on record, and the older library reads it as paid with nothing received.

With an asset exchange:

14. **It lives on this one disk, and it has to be on.** If the disk is lost, or you uninstall the app, move it or restore Umbrel from a backup, its channels and its units are gone, and the wallets behind it have to close the slow way. Put in only what you can lose. See [An asset exchange](#an-asset-exchange).

With any asset:

15. **Do not go back to app 0.48.0 or earlier.** Those versions make the older proof format, so what they send on mainnet is lost, its change included. If a wallet has to go back all the same, first close its asset channels together and wait until the units are back on-chain, never while a close is under way, and then move no asset with the older app. What it does with what this version left: it does not read a channel that this version opened, so nothing answers that channel's peer meanwhile, and nothing watches the channel. In a wallet that holds units this version moved, its assets part does not start and says "The chain could not be reached". The wallet's bitcoin works. Neither loses anything by itself: with this version back, the units and the channel are there as they were.
16. **Update before you move an asset or close an asset channel, and see that whoever you deal with has too.** See [The proof format of today](#the-proof-format-of-today).

## Not covered

- **For assets over Lightning:**
  - Forwarding a payment for anyone else.
  - A payment in more than eight parts, or over the channels of more than one peer, either way.
  - Several assets in one channel. A channel a peer funds with several issuances of one asset is taken, and its row shows each issuance's units on each side, but a channel this wallet opens holds one issuance.
  - Splicing an asset channel, or funding one from both sides.
  - BOLT 12 offers for assets.
  - Receiving an asset while the wallet is offline.
  - A remote watchtower for asset channels.
  - **A peer running Lightning Labs' daemons, in the proof format of today.** See [Peers that run Lightning Labs' daemons](#peers-that-run-lightning-labs-daemons).
- **Fee bumping** (RBF or CPFP) for asset transactions.
- **Spending the bitcoin of an output that holds units no wallet accepts**, or good units beside them. See [The proof format of today](#the-proof-format-of-today).
- **Version 2 addresses**, to receive or to pay.
- **One address, several payments.** An address is for one payment of one amount. A second payment to it sits on chain uncredited, and this app has no way to claim it yet.
- Sending to several addresses in one transaction, choosing coins by hand, and merging small asset outputs.
- Importing a proof file for anything but a payment to one of this wallet's own addresses (an asset somebody holds for you, say), and exporting the proof of an asset this wallet holds without sending it. A proof file here is a transfer's, saved by its sender for its recipient.
- Running a universe server, or syncing with a federation of them.
- Hardware signing, multi-signature and scripted asset keys.

## How this was verified

Three layers, each of which can be run again.

- **Unit tests.** The assets host, the manager's part and the dashboard each have tests beside the code (`cd manager && npm test`, `cd manager/ui && npm test`). With `ASSETS_ENGINE_PREFIX` pointing at an engine prefix, the manager's tests also load the real vendored packages into a real daemon and exercise the contract between them.
- **Regtest, end to end.** `scripts/assets-regtest/` drives a real manager and real wallet daemons against a regtest chain and `tapd`, Lightning Labs' daemon. `tapd` verifies every proof it is given, so an issuance it stores and a transfer it credits are its word that what this app produced is valid, and the app in turn receives what `tapd` mints and sends. The scenarios cover: every kind of mint, with refusals; both directions with `tapd`; wallet to wallet with change, and burn; previews that are cancelled, replaced or abandoned; restarts and outright kills of the daemon in the middle of a mint, a preview, a send and a receive; a request repeated with its key; a reorganisation that takes the mint's block out of the chain; archive, wipe and restore; changing the proof server; switching assets off and on for one wallet; and a proof server that refuses transfer proofs, where the proof goes by file instead, `tapd` verifies each exported file with its own `tapcli proofs verify`, forged files with every checksum right (ten times the amount, a larger issuance, a history cut short) are refused by verification, and what arrived by file is sent on by file and then to `tapd`, which credits it.
- **Testnet4,** against `testnet4.universe.lightning.finance`. Two mints (a normal asset with two decimals and a collectible in one transaction, a grouped asset in another), six confirmations, all three issuances found on the public universe, a second wallet that learned the asset from that universe alone, and a transfer to it that completed on both sides with its proof delivered through the public server. Then the second wallet sent part of it back, the first burned some, both wallets were archived, erased and restored from the archive, held what they held before, and the restored wallets sent and received again. Every proof went through the public server.
- **Testnet3,** against `testnet.universe.lightning.finance`. The same mints, six confirmations, the issuances found on the public universe and learned from it by a second wallet, and a transfer that confirmed. Its proof was refused by the server, so the transfer did not complete through it: see [Transfers and the public universe servers](#transfers-and-the-public-universe-servers). Both refused transfers (an asset with a group and one without) were then completed by saving their proof files from the sending wallet and importing them into the receiving one, which verified each against the chain and credited it. The receiving wallet then sent part of it back, the server refused that proof too, and the first wallet took it by file the same way.
- **Mainnet,** against `universe.lightning.finance`, on 18 November 2026, with Beignet 0.43.1 and the library at `b6162ac`, between two wallets of this app. One mint (a normal asset with two decimals), six confirmations, its issuance proof accepted by the public universe, and a transfer to the second wallet that completed on both sides with its proof delivered through the public server. Then the asset channel run described below. A burn, and an archive restored, were not run on mainnet.

The regtest stack runs Lightning Labs' released `tapd` v0.8.9 with today's proof rules in force from the first block (`--proofactivationheight=1` and `--splittreeactivationheight=1`), and its wallets make and take [the proof format of today](#the-proof-format-of-today) from there on. So the scenarios exercise what mainnet, testnet3 and testnet4 require of a proof and not the older rules a stock regtest `tapd` keeps. `ASSETS_SPLIT_TREE_HEIGHT=0` keeps the older proof format for a stack.

The unit tests and the regtest scenarios were first run on an engine built from the pull request that added the host extension contract, run again on the published Beignet 0.42.0, run again on the published Beignet 0.43.0, run again on the published Beignet 0.43.1, run again on the published Beignet 0.43.2, run again on the published Beignet 0.43.3, run again on the published Beignet 0.43.4, run again on the published Beignet 0.43.5, run again on the published Beignet 0.45.0, run again on the published Beignet 0.45.1, and run again on the published Beignet 0.46.0. The current build pairs Beignet 0.47.15 with the doberge commit that `vendor/doberge.lock.json` names. The asset scenarios below describe the versions tested in each run.

**The current proof format** was run on regtest on 27 December 2026, on Beignet 0.47.11 as published and the library at `c986d54`.

- Against released `tapd` v0.8.9, with the current format from the first block: `01-mint` to `09-proof-files` passed, 171 checks, and `20-ln-open` to `24-ln-crash-restore`, 121 checks. `25-ln-upstream` passed with each of its two peers, `tapd-integrated` and Lightning Terminal v0.17.11: an asset channel with either is refused before anything moves, 3 checks each.
- `02-tapd` and `03-wallets` passed against released `tapd` v0.9.2 too, and `01` to `03` and `20` to `22` in the older format, with no block set.
- A script that is not among the scenarios here took wallets of app 0.48.0, with their channels and transfers, across the block and the update, 77 checks. `tapd` refused what 0.48.0 sent after the block. The updated wallet showed those units apart from its balance, and sent the others on to `tapd`. Sends that were prepared and not out were given up after six blocks and made again. Two updated wallets closed an older channel together and each had its units back, which `tapd` credited, also where the close had been asked for on 0.48.0 and the second wallet was updated 40 seconds or five blocks after the first. A backup that 0.48.0 wrote was restored. 0.48.0 was opened on the new version's data and then the new version again: the channel was there, and paid.
- The same script showed what loses the units of both sides: a close that two wallets on 0.48.0 made after the block, a force close, and a close asked for by the side that was not updated, whose wallet closed by force 12 blocks later.
- The library's own regtest runs passed as well: transfers both ways with `tapd` v0.8.9, which refused the same transfer in the older format, and asset channels on Beignet 0.47.11, whose proofs that `tapd` verified after each close.

None of this was run on testnet3, testnet4 or mainnet, nor an asset channel with a peer that runs `tapd` v0.8.9 or later.

Mainnet was run once, and small, on Beignet 0.43.1. Beignet 0.46.2, which shipped with app 0.44.3, differed from it in seven ways that touch a wallet. It reads an Electrum server that answers transactions only in raw form. A force close with no payment in flight in the channel bids the network's current fee rate (10 sat/vB when the wallet has no fee estimate), where 0.43.1 bid at least 10 sat/vB. A sweep of a bitcoin channel's output is priced from the size of the transaction it builds; the sweeps of an asset channel are priced as before. An asset payment that a peer sends with less bitcoin than the channel's dust limit is refused, and the channel kept, where 0.43.4 and earlier closed it by force. It acts on what it decided for an asset payment it received only once that decision is written down. It holds, claims and sweeps an ordinary payment that comes in over an asset channel as it does one over a bitcoin channel. And when it looks up one transaction, it takes an answer of the Electrum server that failed, that is missing, or that is of another transaction as an error, not as the transaction. The mainnet run closed no channel by force. The library this app bundles adds fourteen changes to the one mainnet ran on (`b6162ac`). The one that matters most is [the proof format of today](#the-proof-format-of-today): the mainnet run was made in the older one, before the block from which mainnet takes only the current one, and mainnet has not been run since. The newest is that what lies on the units pays for sending and burning them, and that a send which the network refuses is taken back, as [Bitcoin locked with assets](#bitcoin-locked-with-assets) and [Fees](#fees) say. The other twelve: three are in how a closed channel's assets come home: a wallet now reads from the chain that the peer claimed a payment on chain, or took the outputs of a commitment the wallet had revoked, where it used to wait for good on a sweep of its own. Three more are what an asset invoice carries and offers, a payment in parts either way, and an invoice that reads lost, as [Invoices, payments and prices](#invoices-payments-and-prices) says. Two more: a price or a payment waits a moment for a channel that is reconnecting, and an ordinary payment a peer sends over an asset channel is taken, as [The bitcoin in an asset channel](#the-bitcoin-in-an-asset-channel) says. Two more: a channel a peer funds with units of up to three issuances of one group is taken, as [Opening a channel](#opening-a-channel) says, and a peer that asks which assets the wallet offers for a channel is answered, with none. The last two: a channel this wallet opens is funded from as few of its coins as will do, where every open gathered all of them, so its miner fee falls; and units that a closed channel or a transfer brings while the chain server does not list their coin yet are counted once it does, where they stayed out of the balance for good.

What is covered by unit tests only, because the regtest stack cannot produce it: a preview expiring by the clock, a transaction that waits an hour unconfirmed, and Tor mode.

**Asset channels** were run on regtest on Beignet 0.46.0 as published and the library at `e4dd611`, installed by `scripts/engine-prefix.sh` with no installed file changed, through a real manager and real daemons, between two wallets of this app. The five scenarios `20-ln-open` to `24-ln-crash-restore` passed, 121 checks. They cover: what an open costs and the refusals before anything is funded; one open however often it is asked for; an invoice and its payment in both directions, repeated with its key, at the limits each way, at a price that is gone, and across a restart of both daemons; a close agreed by both sides; a close by force with the peer stopped, the wait before a share can be swept, both sweeps, and the swept units sent on; daemons killed before an open has answered, as it answers and during a payment; and the opener restored from an archive, where the channel reads as one its node no longer holds and the peer closes it by force. At each stage the two wallets held between them exactly what was minted, and after each close the units that came back were handed to `tapd`, which verified their proofs and credited them. Four more runs, by scripts that are not among the scenarios here, passed on the same builds. A side with too little bitcoin left to carry a payment was refused in words and could pay again once it had been paid (7 checks). A channel was closed by force with a payment in flight, the payer took the payment back on chain after its expiry, and `tapd` credited everything both sides held (15 checks). The same close was run again with the fee coins watched (15 checks). The payer's node made four fee coins of 2,380 sat for the claims, and kept the two the claims left frozen until the channel was resolved for good, 98 blocks after everything was home. Two blocks later it handed them back: spendable bitcoin rose by their 4,760 sat, the wallet's bitcoin in all stayed the same, and a channel opened afterwards opened and paid. A commitment that had been revoked was published: one wallet was put back from a copy of its data taken while it held 30,000 units of the channel, after it had paid 25,000 of them back, and closed by force on that old state. The other wallet took everything in the channel with the penalty, and `tapd` credited all 100,000 units it then held. The wallet that published the old state read its channel closed, with nothing left in it (15 checks). The nine on-chain scenarios passed beside them, 171 checks.

**Against a peer that runs Lightning Labs' daemons** (lnd with tapd in one process, on the stack's chain), `25-ln-upstream` passed through a real manager and a wallet daemon of this app, 32 checks, against each of two builds with no patch: Lightning Terminal v0.17.11 as published (with `ASSETS_UPSTREAM_PEER=litd`), and `tapd-integrated` built from taproot-assets `0ab6c01c`. On 19 November it passed the same 32 checks against Lightning Terminal v0.17.10 as published (lnd v0.21.6-beta, taproot-assets v0.8.8). A probe then opened from a wallet of this app to Lightning Terminal v0.17.5-alpha as published (lnd v0.21.3-beta, taproot-assets v0.8.4), 9 checks: the wallet refused the peer's signature on the first commitment, the open ended with the wallet's words, no funding transaction reached the mempool or a block, and the wallet held its bitcoin and its units as before. The checks: the open, in the form of HTLC signatures tapd signs with one delay of 144 blocks on both sides; an invoice of the peer paid, an invoice of the wallet paid by the peer; both restarted and a payment again; a price quoted by the peer and shown as one; a node with no asset paying an invoice of the wallet in bitcoin, the wallet receiving the asset through the peer; the wallet paying a bitcoin invoice of that node with the asset, that node's invoice settled; a close together; a close by force from the peer and one from the wallet with the peer stopped. At each stage the wallet and the peer held between them exactly what was minted, and every share that came home to the wallet was handed to the stack's `tapd`, which verified it. doberge's own example ran the same peer without the app and passed. A second script, against `tapd-integrated`, had the wallet pay three hold invoices of the peer (31 checks). `POST /pay` answered `PENDING` while the peer held each one. The first was settled and read complete. The second was cancelled, read failed, and its units were the wallet's again. The third the peer settled while the wallet was stopped, and claimed on chain with the preimage before it expired. The wallet came back, read the preimage from the chain, and its payment read complete; its share of the channel came home, and `tapd` verified it. A third script had each of the two peers, `tapd-integrated` and Lightning Terminal v0.17.11, open asset channels to a wallet of this app, 38 checks against each. The peer funded a first channel from units the wallet had sent it, with nothing pushed. Five payments from a node with no asset came in through the peer, each with 354 sats of the peer's; until the fifth the wallet refused to pay for want of bitcoin on its side. It then paid the peer and closed the channel together. The peer opened a second, pushing 10,000 sats: the wallet paid at once, and the peer closed it by force. A fourth script had the wallet open a channel to each peer, and a node with no asset paid it twice through the peer, each payment worth more than the peer could spend on its side, 12 checks against each. A fifth had each peer pay three invoices of the wallet in a row, each worth less than the channel's dust limit, with tapd's `SendPayment` and records its caller built: each payment was refused and the channel kept, and a payment worth more then went through (19 checks against each). The channel came back by itself after each payment ended. On runs of earlier builds the wallet's next dial once waited past the three minutes the script allows after the third refused payment in a row, and the script dialed first: the wallet waits longer before each new dial while a payer keeps trying, as [Peers that run Lightning Labs' daemons](#peers-that-run-lightning-labs-daemons) says. A sixth had each peer open an asset channel to a wallet of this app that also held a bitcoin channel with the same peer, 22 checks against each. An invoice of the wallet in bitcoin named the bitcoin channel and offered to be paid in parts, and the node with no asset paid it through the peer, which sends a payment over either of its channels to the wallet: on the runs of this app's builds, over the bitcoin channel through `tapd-integrated` and over the asset channel through Lightning Terminal, where the wallet took it, its bitcoin joining the wallet's side of the asset channel and no units moving. An asset invoice named one way in, through the peer under the quote's own channel id, and no bitcoin channel, and offered to be paid in parts, since one unit is worth less than what a part carries and the channel takes two parts at once; that node paid it through the peer, and nothing moved on the bitcoin channel. lnd's stored record of that payment lists one HTLC, which settled; lnd keeps no failed attempt in that record, so the run cannot show whether the peer refused an earlier one. A seventh had the node with no asset pay an asset invoice of the wallet for 20,000 units in two parts through each peer, on the terms the invoice names, lnd's default ones for a channel the peer opened: both parts reached the wallet under the one price, on the payer's first try, each with 354 sats of the peer's bitcoin, and the invoice read paid with 19,999 units, the figure the app gave for the invoice, its row and the channel once both parts had ended; closed together, `tapd` verified the 19,999 (21 checks against `tapd-integrated`, 22 against Lightning Terminal v0.17.11). An eighth had the wallet pay an invoice of that node for 8,920 sats, about 9,010 units, in parts over two asset channels with each peer, 6,000 units on the wallet's side of each: the peer would not price the whole, more than one channel holds, and priced each channel's half; both parts went at once, the invoice settled, and each channel moved its 4,505 units and one carrier of 355 sats; closed together, `tapd` verified everything that came home (16 checks against `tapd-integrated`, 17 against Lightning Terminal v0.17.11). A ninth had each peer itself pay an invoice of the wallet in bitcoin, the wallet's bitcoin channel holding nothing on the peer's side, so that the payment could come in only over the asset channel (26 checks against each): the wallet took it, its own log naming the asset channel for it and no refusal; its bitcoin in asset channels rose by the payment and its Lightning balance did not; no units moved; an asset payment came in over the channel afterwards, and the close together brought the bitcoin of the wallet's side home, all but the 1,000 sats the units ride on. A tenth had each peer fund asset channels to a wallet of this app by group key, from units of several issuances of one group that the wallet had created and sent it, 67 checks against each. The first channel held units of three issuances, with nothing pushed. Payments from the node with no asset came in through the peer until the wallet could pay, and the wallet paid the peer by group key. The wallet was restarted with the channel open, read it as before and was paid again. A payment in worth more than the peer's side held of any one issuance arrived as units of two, and the wallet then paid out more than its own side held of any one. The channel was closed together with the wallet's share in units of more than one issuance. A second channel held units of two issuances, was paid across both, and the peer closed it by force. After each close the peer's share of each issuance came home to it, and all the wallet held of each issuance was handed to the stack's `tapd`, which verified it. A third channel, of four issuances, was refused by the peer's own `tapd`, which funds a channel with at most three asset IDs, before the wallet was asked.

**Asset channels on testnet4** were run through this app between its two testnet4 wallets, on 17 and 18 November 2026, with Beignet 0.43.0 and the library at `452dc24`, against the public universe. The run covered:
- an open each way;
- three payments, each repeated with its key and paid once;
- a close agreed by both sides;
- a close by force with the peer stopped, then the 144 blocks before a share can be swept, both sweeps, and the swept units sent on through the public universe;
- both wallets archived, and the archive restored into a separate manager, where each held exactly the assets and the bitcoin it held when archived.

The two wallets held all their units between them at every stage but one. After a reorganisation took the block of the first close out of the chain, the second wallet's books lacked 20,000 units, though they were safe on chain. The three faults in the library behind that were fixed before the run went on. The library this app bundles is that build with four later changes.

**Asset channels on mainnet** were run once, and small, through this app between two of its wallets, on 18 November 2026, with Beignet 0.43.1 and the library at `b6162ac`. The run covered an open of 40,000 units with 100,000 sat, then a payment each way, each repeated with its key and paid once, then a close agreed by both sides. The two wallets held all 100,000 units between them at every check.

**The released image, the dashboard and an upgrade** were run on regtest on 19 November 2026, on app 0.42.0's image as its build published it, on one data directory made by app 0.41.0. On 0.41.0: two wallets, a plain channel between them, a payment and an invoice left unpaid. On 0.42.0 both wallets started with their channel, history and on-chain balances as they were, and paid over the channel opened on 0.41.0. The dashboard was then walked against those two wallets, every step a click: an asset created on one, looked up by its ID on the other and sent to an address made there; an asset channel opened from the Channels tab; a Lightning invoice in the asset made on one wallet and paid from the other; the channel closed together from its row. At each step the two wallets held between them every unit that was created. Taken back to app 0.41.0, both wallets started and paid over the plain channel, first with no asset channel open and then with one open, which 0.41.0 left out. Back on 0.42.0 that channel was open with each side's units as before, paid again, and closed together.

**An asset exchange by the rules of mainnet** was run on regtest on 1 January 2027, on Beignet 0.47.15 and the library's 0.2.0 as published, in the image of this app. Every act of its owner was pressed on its page, and two of its four wallets were the asset wallet of the app Chicory for Umbrel: `32-exchange-mainnet-rules`, 143 checks. A wallet that nobody had named was refused. One changed 972,567 of the 989,603 sats on its side, with the app stopped in the middle of it, received payments and made some, and changed back after it had been taken off the list. A change waited while the Electrum server gave no headers, and another one that began meanwhile was not made. Two channels were closed together, and two by force while blocks cost much and the exchange had no bitcoin: the page asked for a coin, and what would have cost too much waited until blocks cost less. Each close cost what the page had said or less. At the end every sat and every unit was counted on all sides. The same scenario passed by requests, with nodes in the place of that app, 86 checks. There the exchange also sent its bitcoin out: after each change a look named all free bitcoin that its channels do not need, and beside three channels one press sent 2,530,278 sats, the fee included. `30-exchange` passed with 26 checks, and `31-exchange-offer` with 75. None of it was run on mainnet.

Not run through this app: a payment in flight that a wallet of this app, as the payee, claims on chain, since the app offers no hold invoice to stage one. doberge's own regtest example, which drives two nodes of this engine without the app, passed on Beignet 0.43.0, again on 0.43.1, again on 0.45.0, again on 0.45.1 and again on 0.46.0, and covers it. Nor a channel that a node of this engine funds with units of several issuances of one group: that example, on 0.46.0, opens such channels between two nodes of this engine and closes them, together and by force. Not run on mainnet:
- a close by force;
- a payment in flight that goes to the chain;
- a peer that runs Lightning Labs' daemons;
- a payment to or from a node beyond the channel's peer.

## An asset exchange

Settings has a section **Asset exchange** while one can be made on the app's default network, or once there is one. That is so on regtest, and on mainnet where the engine in the image names that it makes and runs such wallets there (`mainnetFinalWallets:v1`, in the list of its surfaces). An engine without that makes none and does not start one that is there, and the page says so. An asset exchange is the node that the asset wallets of Chicory connect to, to change bitcoin into an asset and back, and to pay. It trades nothing before you have made it an offer.

It is a wallet of its own and not one in the list. No wallet's setting or feature reaches it (guardians, fees, offline receive, swaps, just-in-time channels, the assets host above), and it takes no part in the backup archive. There is one for each network.

- **It belongs to its disk.** The engine makes it with words of its own (`beignet init --asset-conversion`) and binds it to the very files it made. Copied, moved or restored, it never starts again. Its words bring back the bitcoin that it has on chain, once it is removed and they are imported as a wallet, and no units and no money in channels.
- **It has to be on.** Nobody else watches its channels. Do not leave this Umbrel or the exchange off for more than a few hours, and never while a payment is under way. The page says both of these before one is made, and at its top for as long as there is one.
- **It is only reached by its link**, over an Iroh relay. No port of it is open to your network. The relay and its directory, which n0 runs, see this Umbrel's IP address, and the directory lists the exchange's endpoint ID with its relay.
- **It cannot be turned off or removed while a wallet has a channel with it.** Its page closes one, [together with the wallet or by force](#the-wallets-behind-it). The same goes for its own channel to the network. Nor is it removed while a unit or 1,000 sats are left in it or still come back from a channel that was closed, while a payment out of it waits for its block, or while an address for units waits for its payment. Such an address that nobody will pay can be taken off the list, and units that are sent to it once the exchange is removed are lost.

Its record is `asset-exchange.json` in the app's data directory and its files are `asset-exchange/<id>/`. A version of the app from before the exchange leaves both alone and does not run it, so nothing watches its channels meanwhile; a later one starts it again. That older version also takes the exchange's words as a wallet, which this one refuses. The page then names the wallet. A removed exchange leaves its folder on the disk, words included.

Its page takes in three things:

- **Bitcoin.** You say for how many wallets at a time it has to be enough, and how large their channels are. The library's module in its daemon keeps that, works out what it takes at today's fees, and splits what came in into coins of the right size, for a network fee out of the exchange's own bitcoin. Coins are never joined, so one payment can do what several of the same sum do not. Until a split has its first block, payments in an asset can be refused. Every number about it is the module's. After each payment the address is another one.
- **Units, in pieces.** Each piece has an address of its own, which holds its asset and its amount, and a wallet of this app pays it from its Assets tab. The amounts of one asset's addresses differ by its smallest unit, because the piece that is there is all that tells which address was paid. Send to each once: a second payment lies on chain under the exchange's key, where neither the exchange nor the app finds it. At most 20 addresses wait at a time. Units leave only when a wallet buys them. What came without an address made here stands apart on the page, and nothing is traded with it.
- **One channel to the network**, without which the wallets behind it can pay only each other. A wallet of this app opens it from its own bitcoin, on a press that shows the size, the network fee and what stays free in that wallet. The app looks at the price again right before it opens it, and opens nothing when that has risen. In a rare case the fee can still be a little higher than shown: when coins of that wallet go elsewhere in the same moment. Once it is open that wallet pays half of it to the exchange, over the channel and for nothing, within three days of the press or not at all. When less than a quarter is left on one side, the page offers to even it out, and that is a press too. So is closing it, together with the wallet: the page says about what that costs and which of the two pays.

Nothing else that an exchange does spends money of a wallet. **The channel is public**, like the others of this app: the network sees the ID of both nodes, the size of the channel and the transaction that opened it, so everybody can see that the exchange and that wallet belong together.

**Its bitcoin can be sent out again**, all that may go, in one payment to one address. The page first shows what arrives there, the network fee and what stays, and a press within ten minutes sends that. Meanwhile the exchange cannot use this bitcoin. Going back or leaving the page gives it back. These stay:

- What carries units, what something under way holds, and what has no block yet.
- At least 25,000 sats for each channel whose end may have to pay a fee of its own: one that stands, opens or is being closed, and one that was closed by force until that is settled. A coin goes whole or not at all. Only coins at an address that begins with `bc1q` count for this, because the engine pays such a fee with no others. So those at a taproot address always go, such as what a switch gave back.

When the engine and the library's module do not agree on which bitcoin is free, nothing goes. Where nothing is left that a wallet could change with, no wallet can change to an asset or back until bitcoin comes in again, and the page says so before the press. Until the payment has a block, the page shows its transaction's ID and the app offers the same one to the network again. Its fee cannot be raised afterwards.

### What it offers

One asset at a time, chosen by its whole ID, at the price of bitcoin of the moment. The app never makes an offer or changes one by itself. The form says what the numbers come to before the press, and the press takes what it showed or nothing.

- **What one unit is worth**: a number of dollars, a number of sats, or what USDT trades at.
- **What you earn** on each trade: 0.5% to 10%, and a little more than that at the least for small wallets. About 355 sats of bitcoin go with each payment in the asset for good, from whoever pays to whoever is paid.
- **The largest wallet**, in sats. Wallets change one at a time: two of that size wait for each other. With the largest that there can be [on mainnet](#what-mainnet-limits) only the most a day bounds how many change at once.
- **The most a day**, in sats, for what it sells and for what it buys, each. A day begins at 00:00 UTC, and the page gives the time of your browser. The exchange counts in units, and gets as many as the lowest price of the day buys for that many sats, so whatever the price does, no side trades more sats than you typed. No price lifts that again on the same day, and from one day of trading to the next it grows by a tenth at the most, also when many days without any lie between them. Only a press of yours counts by the price of now, less what was traded before. Once a side has used up its day, nothing more goes that way until the next one, and the page says so.

The form begins with 1%, a largest wallet of 1,000,000 sats and twice that a day. Each can be typed over.

What a wallet needs to come back limits these numbers. A full wallet holds up to one and a half times what it changed, and all of it has to fit into one day, so the form refuses a most a day under 1.65 times the largest wallet. When the price moves so far that a wallet no longer fits, the page says so first of all, with a press that raises the most a day and what that can cost.

**A wrong price is what can cost you money.** With one that is wrong by 10% for a whole day, whoever trades gains up to a tenth of the most a day. However wrong it gets, the first day costs at most 1.1 times the most a day on each side, also with a price that you type while the offer stands. What you type on the form is another matter, since the day is counted by it, and nothing checks it. Half of what one unit is really worth costs up to the most a day, and a tenth of it up to nine times that. So does bitcoin's price where no exchange says one and you type twice or ten times the real one. The form says what each of these comes to before the press.

**The price** comes from Kraken, Coinbase and Bitfinex, which are asked over the app's Tor every 30 seconds for as long as an exchange has an offer and is turned on. Two of them have to agree within 0.5%, for five minutes when they are only two after a start. A jump of more than 3% counts once it has held for five minutes. The app hands the price to the exchange's daemon in a file, and it lives for two minutes. Without one nothing is traded: no wallet can change, pay or be paid. You can type a price, which counts for 24 hours or until the machine restarts, and nothing checks it. The page shows how far it is from the last one of the exchanges before it is used.

**Two ways to stop**, neither of which waits for anything:

- **Stop selling.** No wallet can change to the asset or be paid in it. Each can still pay and change back.
- **Stop everything.** No wallet can pay, be paid or change back until you start it again. What the exchange has taken on already still ends.

Both last over every restart. If the disk does not take one of them, it counts all the same, but would be forgotten once the app starts again, and the page says that until it is saved. The page says that everything is stopped once the exchange's daemon has confirmed it. Until then it gets no price, so nothing is traded after twelve minutes at the latest, and the app goes on trying. Turning the exchange off is another thing: it ends the daemon, and then nobody watches its channels.

After a restart the offer goes on as soon as there is a price. After an update that finds the price in another way nothing is traded until you have looked at the offer again, and the page says so.

### What mainnet limits

On mainnet the library limits what an exchange can have at stake. The page says each limit, with its figure, where it counts. None of them refuses a payment, a change back or a close. Only the last one makes a change and a close wait, for as long as it lasts.

| What | On mainnet |
| --- | --- |
| Whom it sells to | Only the wallets that you name, by the ID that the wallet's own app shows, or by its link. Only you see the names. One that you take off the list can no longer change to an asset. It can still pay, be paid and change back, and a press puts it on the list again |
| What it sells | One asset, which was issued since December 2, 2026 and cannot be re-issued. It makes no address for units of any other |
| What a wallet changes at once | All that it has, but for a small part that stays in its channel: at least 100,000 and at most 1,000,000 sats. A wallet with too little or too much on its side says so in its row. Before it changes, all of its channel has to fit into what is left of the most a day, also the part that does not change |
| What all of them hold together | 5,000,000 sats' worth. The page says when four fifths of that are held |
| How large the channel of a wallet is | 5,000,000 sats at the most, both sides together. The channel to the network has no such limit |
| When units count | Once they have six blocks. A channel counts after three |
| When its Electrum server gives no answer, too little to check a block, or no new block for a day | No wallet can change to an asset, and a change or a close that is under way waits. Use another server if it lasts |

Where the network fee of a change is more than a tenth of what the wallet changes, the wallet's app asks its owner to agree to it first. Above 50 sat/vB the exchange splits its bitcoin only into the small coins for the first payments, and above 200 not at all.

On regtest an engine whose settings file has `"mainnetRulesOnRegtest": true` goes by all of these, to try them out. The app does not write that.

### The wallets behind it

The page lists each by its node, with the name that you gave it, what it has in its channel and when it was last there. A channel ends in one of three ways:

- **The wallet changes back to bitcoin.** That is its own way, and the one that costs it least.
- **Closed together**, on a press on this page, while the wallet is connected. Each side gets its own on the chain. With units in the channel the wallet pays the network fee. Of a channel of bitcoin alone each side makes a closing transaction that it pays for itself, and either can be the one that is mined, so the page says what it can cost you at most. Until both have signed, such a close waits for the wallet and for payments that are on their way. The page says which, and the channel can still be closed by force.
- **By force**, for a wallet that is gone for good. It cannot be undone, and your side comes back after about a day. Its bitcoin then lies under the units that come with it, and can be used again once a wallet takes those. You pay for bringing your side home: up to about 150 vB, on mainnet at the fee of the moment, and elsewhere at one and a half times that and at 10 sat/vB at the least. The closing transaction pays the fee that it was signed with. Where blocks on mainnet cost one and a half times that or more, the exchange adds bitcoin of its own at once, and it adds more if they do not take it: on a channel with units up to 25,000 sats, and 15,000 more for each payment that is open, and on one of bitcoin up to a tenth of its side. Before the press the page counts what goes to it at once, and says the most of it. It needs a coin for it, and where it has none the page says about how much to add. The units of the wallet reach the chain as well, but its app has no button yet to send them on.

After an older copy of the disk was put back, only the wallet can close a channel that has gone on since, and the exchange does not know how much of it is its own. The page says so in place of both ways. Bitcoin comes back once the wallet has closed such a channel.

The routes, under `/api/asset-exchange`, answer only what fronts the app with Umbrel's sign-in and loopback, and only the app's own page (`x-beignet-asset-exchange: 1`, JSON, same origin):

| Route | What it does |
| --- | --- |
| `GET /` | `networks` where one can be made, and the `exchanges` with their state |
| `POST /` | Makes the one of a network: `{ network, electrum }`. Asked again it answers with the one that is there |
| `GET /:id` | Its state, and once its words are confirmed its `offer`, how it is `trading`, its `price`, what was traded `today`, its `link`, what the network `limits`, the wallets that are `named`, the `wallets` behind it, its `stock`, its `channel` to the network, its last payment out (`sending`) and what it warns of |
| `PATCH /:id` | Another Electrum server: `{ electrum }`, taken when it answers and is on the exchange's chain |
| `POST /:id/recovery-phrase`, `POST /:id/phrase-saved` | Shows its words, and confirms that they are written down |
| `POST /:id/start`, `POST /:id/stop` | Turns it on and off |
| `DELETE /:id` | Removes it: `{ name }`, its name as it is shown |
| `POST /:id/named`, `DELETE /:id/named/:nodeId` | Puts a wallet on the list of those that it sells to, or gives one that is there another name: `{ wallet, name }`, with the wallet's ID or its link. Takes one off |
| `POST /:id/wallets` | For how many wallets its bitcoin has to be enough, and how large the channel of each is: `{ wallets, sats }` |
| `POST /:id/bitcoin-address` | Its address for bitcoin, the same one until that was paid |
| `POST /:id/sending` | Signs one payment of all bitcoin that may go out, and sends nothing: `{ address }`. The state's `sending` is how the last one stands, with what arrives, its fee and its transaction's ID, and of one that was not sent also what stays |
| `POST /:id/sending/confirm`, `POST /:id/sending/cancel` | Sends that one, or gives its bitcoin back: `{ requestId }` |
| `GET /:id/assets` | The assets in units that the wallets here hold, to choose from. Where the network limits what it can sell, each with the `problem` that keeps it from selling that one, or null |
| `POST /:id/unit-addresses`, `DELETE /:id/unit-addresses/:address` | Addresses for pieces: `{ assetId, units, pieces }`, with `units` as text. Takes one off the list |
| `POST /:id/offer/numbers` | What a form comes to and what is wrong with it: `{ assetId, worth: { kind, amount }, earn, largest, most }`, all as they were typed, with `typed` for a price that comes with it |
| `PUT /:id/offer` | Offers it: the same, and what was `shown`: `{ units, revision }`. `sure` for one that is more than a tenth away from the last |
| `POST /:id/offer/raise` | Raises the most a day to what a warning showed: `{ mostSats, units, revision }`. `sure` where the price of now is more than a tenth above the lowest one of the day |
| `POST /:id/offer/selling` | Stops selling and sells again: `{ selling }` |
| `POST /:id/offer/typed`, `PUT /:id/offer/price` | How far a typed price is from the last one: `{ dollars }`. Uses it, or the exchanges' again with null: `{ dollars, revision, sure }` |
| `POST /:id/trading/stop`, `POST /:id/trading/start` | Stops everything, and starts it again |
| `GET /:id/wallet-channels/:channelId/closing`, `POST /:id/wallet-channels/:channelId/close` | What closing a wallet's channel comes to, `together` and by `force`, and closes it for that: `{ by, holdsSats, units, feeSats }`, by force only with `sure` |
| `GET /:id/network-channel?sats=` | What each wallet would pay for a channel of this size and what it keeps, or why it cannot open one |
| `POST /:id/network-channel` | Opens it, for no more than that: `{ walletId, sats, satsPerVbyte, feeSats }` |
| `POST /:id/network-channel/even` | Evens it out: `{ sats, to }`, where `to` is `exchange` or `wallet` |
| `GET /:id/network-channel/closing`, `POST /:id/network-channel/close` | About what closing it costs and who pays that, and closes it for that: `{ channelId, feeSats, paidBy }` |

## For operators and developers

| Setting (app environment) | Effect |
| --- | --- |
| `BEIGNET_ASSETS=off` | No wallet loads the assets host; the tab is hidden |
| `BEIGNET_ASSETS_MAX_FEE_RATE`, `BEIGNET_ASSETS_MAX_FEE_SATS` | The fee ceilings above |
| `ASSETS_REGTEST_UNIVERSE_COURIER`, `ASSETS_REGTEST_UNIVERSE_REST`, `ASSETS_REGTEST_UNIVERSE_CA` | The universe a regtest wallet uses: a local tapd's courier address, REST gateway and certificate |
| `BEIGNET_ASSETS_SPLIT_TREE_HEIGHT` | For regtest wallets only: the block from which they take only [the proof format of today](#the-proof-format-of-today), which they then make at every height, as `tapd --splittreeactivationheight` does. Without it a regtest wallet makes the older one. A wallet on any other network goes by that network's own block, whatever is set here |

A wallet's record carries `assets: { enabled, universe }`, set with `PATCH /api/wallets/:id`, and reports `holdsAssets`, the host's `phase` and `error`, whether its backup file exists (`backupFile`) and why the last archive left its assets out (`notArchived`). `GET /api/config` reports `assetsAvailable`, `assetChannelsAvailable` and the `universeServers` the app knows.

**Asset channels.** There is no app setting for them. The manager tells each wallet's daemon whether its assets host may use asset channels (`BEIGNET_ASSETS_LIGHTNING`, `full` or `off`), from what the engine can carry, whether the wallet has Lightning, and whether its channel backup is kept by guardians. The fee ceilings in the table above hold for a channel's funding too, and the limits for the fees of channels on chain are in [Fee coins](#fee-coins).

The routes, under `/wallets/:id/api/x/assets`:

| Route | What it does |
| --- | --- |
| `GET /channels` | The wallet's asset channels, `{ channels: [] }` on a wallet that cannot have one |
| `POST /channels/quote` | What an open would cost: `channelSats`, `pushSats`, `feeSats`, `totalSats` |
| `POST /channels/open` | Opens a channel |
| `POST /channels/close` | Closes one, by `channelId`. `force: true` closes without the peer. Where that would lose units it is refused with `FORCE_LOSES_UNITS` unless the request says `loseUnits: true` as well |
| `POST /channels/reclaim` | Takes back the funding of an open that has not confirmed |
| `POST /invoices/quote`, `POST /invoices`, `GET /invoices` | Asks the peer, makes an invoice, lists the invoices made |
| `POST /pay/quote`, `POST /pay` | Asks the peer what an invoice takes, and pays it |

An open, a reclaim and a payment carry an `X-Idempotency-Key`, and the same key never does the thing twice, also across a restart. On a wallet without asset channels every one of these but `GET /channels` refuses with `LIGHTNING_UNAVAILABLE`.

`POST /pay` answers within 30 seconds with a `status`: `COMPLETED`, `FAILED`, or `PENDING` for a payment that is still going. The wallet's node keeps that first answer for the key in memory for a day, so the same request asked again answers `PENDING` again until the wallet restarts, even after the payment has ended. After `PENDING`, read how it ended from its row, `ln-send-<paymentHash>`, in `GET /activity?kind=ln-send`: its `state` ends `complete` or `failed`. The dashboard reads the row. `POST /pay/quote` answers with `sendable`, what your channels with one peer can send together, and `parts`, how many the payment goes as. A payment in parts has `parts` in the answer and on its row, how many went out, and `planned` where the sending stopped before all of them did. `GET /invoices` gives each invoice a `status`, `OPEN`, `PAID`, `EXPIRED` or `LOST`, and `receivedAmount`, what a paid invoice brought in: up to a unit for each part under `assetAmount`, and `0` for a lost one.

`GET /status` carries `assetChannels`, the number of channels that are not over, and `lightning`:

| Field | Meaning |
| --- | --- |
| `mode` | `full` or `off` |
| `usableChannels` | How many channels can carry a payment now |
| `feeCoins` | `null` when the node cannot say. Otherwise `possible`, `neededSats`, `largestConfirmedSats`, `ready`, `budgetRemainingSats`, and `reason` when not possible: `FEE_FUNDS_UNAVAILABLE` or `FEE_BUDGET_EXHAUSTED` |
| `unavailable` | Only when the node does not offer asset channels to its peers: `{ code: 'NOT_ADVERTISED', message, reason }` |
| `warnings` | `[{ code, text }]`, each a sentence to show: `CHANNEL_MISSING`, `CHANGE_NOT_BACK`, `RECOVERY_STUCK`, `FEE_COINS_UNAVAILABLE`, `FEE_BUDGET_EXHAUSTED`, `FEE_POLICY_REFUSED`, and first those of a channel in the older proof format: `CHANNEL_OPENING_OUTDATED`, `CHANNEL_CLOSING_OUTDATED`, `CHANNEL_OUTDATED`, `CHANNEL_OUTDATED_ONE_SIDE`, `CHANNEL_UNITS_LOST`. `warning` is the same sentences joined |

A channel in the list has a `state`: `OPENING`, `NORMAL`, `CLOSING`, `FORCE_CLOSING`, `CLOSED`, `FORCE_CLOSED`, `FAILED` (an open that ended, with `failure: { code, message, detail }`: the message is the host's own sentence, and `detail`, present only when the wallet's node gave a reason, is that reason in the node's words, which the dashboard shows small beneath the sentence), `ERRORED` (the node gave it up after its funding was on chain; one it gives up before that stays `OPENING` until the open ends, since nothing is on chain to close) or `MISSING` (on record, not held by the node). A state the host has no word for is passed on in the node's own. `peerConnected` says whether the peer is there, and amounts of an asset are strings. `undeliveredOutcomes` is on a channel only while above zero: how many results of earlier payments the wallet has not taken in yet. A payment through that channel is refused with `OUTCOMES_UNDELIVERED` until it has, and the row says so. `recoveryWaitsUntil`, there only while a close waits out a time lock, is the block height after which what is in the channel comes back on-chain. `sendablePayments` and `receivablePayments`, there only when the wallet's node says, count how many more payments this side's bitcoin in the channel carries, and the peer's side's to this wallet. At 0 that way carries nothing whatever units the side holds: `sendable` or `receivable` reads 0, and a payment or an invoice is refused with `CHANNEL_BITCOIN_SHORT` or `PEER_CHANNEL_BITCOIN_SHORT` before the peer is asked.

What an earlier version left in [the older proof format](#the-proof-format-of-today) is told in these places. None of them is there otherwise:

| Where | What |
| --- | --- |
| `GET /status`, `warnings` | `[{ code: 'UNITS_REFUSED', text }]` while the wallet holds units that no wallet accepts |
| An asset in `GET /balances` | `refused: { amount, since }`, those units and the block, which are in no figure of `balance`; and `heldBack`, the part of `balance.onchain` that cannot be sent yet because it shares an output with them |
| A channel | `oldFormat`: `update` (update the other side, then close together), `close` (all units on one side: close it together), `closing` (a close is under way: update the other side now, and keep both running until it is done), `opening` (take the funding back), `lost` (funded after the block: its units are lost), `failed` and `forced` (a force close is left, or under way, and loses the units). `oldFormatSince` is the block, or `null`. `peerUnreachable: true` while the peer is needed and the wallet could not connect to it |
| A row of `GET /activity` | `failure` with the code `OLD_FORMAT` for a transfer that is not sent or a receipt that cannot be credited, `OVERTAKEN` for a transfer that never can confirm, because an earlier one that was given up did and used the same units or the same coin for its fee; `notice` with the code `OLD_FORMAT` for a transfer that confirmed and that no wallet accepts |

Every refusal carries a `code` and a sentence that can be shown as it is. The codes a client of these routes meets:

| When | Codes |
| --- | --- |
| The wallet cannot use asset channels now | `LIGHTNING_UNAVAILABLE`, `LIGHTNING_NOT_ADVERTISED`, `ASSETS_STARTING`, `ASSETS_STOPPING` |
| The older proof format | `CHANNEL_OUTDATED` (a payment, a price or an invoice over such a channel), `PEER_OUTDATED` (an open or a close together with a peer that is not updated), `PEER_NOT_SUPPORTED` (an open with a peer that runs Lightning Labs' daemons), `FORCE_LOSES_UNITS`, `OLD_FORMAT` (asked to broadcast such a transfer again) |
| A send or a burn | `INSUFFICIENT_BTC`, with `missingSats` and, where some is set aside, `keptSats`. `FEE_TOO_LOW` and `INPUT_GONE` (the network took nothing at that fee, or the bitcoin for its fee was gone, and it was taken back), `SENT_ALREADY` (an earlier try of the same went out after all), `EARLIER_TRY_OPEN` (an earlier one of that asset still may). `NOT_REFUSED`, of `POST /transfers/cancel`, which takes back by its `id` one that the network does not take |
| Opening | `PEER_UNREACHABLE`, `PEER_NO_ASSET_CHANNELS`, `CHANNEL_MODE_UNAVAILABLE`, `FUNDING_INPUTS`, `INSUFFICIENT_BTC`, `CHANNEL_ASSETS`, `NO_PROOF_SERVER`, `FEE_TOO_HIGH`, `FEE_POLICY_REFUSED`, `IDEMPOTENCY_KEY_REQUIRED`, `CHANNEL_CANCELLED`, `CHANNEL_OPEN_INTERRUPTED`, `CHANNEL_OPEN_FAILED` |
| Closing and taking a funding back | `CHANNEL_NOT_FOUND`, `CHANNEL_OPENING`, `CHANNEL_MISSING`, `CHANNEL_NOT_FUNDED` (a force close of a channel whose funding transaction is not on chain), `CHANNEL_ERRORED`, `PEER_OFFLINE`, `CHANNEL_CLOSE_FAILED` |
| Asking the peer | `PEER_GAVE_NO_PRICE`, `TOO_MANY_QUOTES`, `QUOTE_EXPIRED`, `QUOTE_CHANGED`, `RATE_TOO_COARSE`, `PEER_OFFLINE` |
| Invoices and payments | `BAD_INVOICE`, `ALREADY_PAID`, `PAYMENT_IN_FLIGHT`, `INSUFFICIENT_OUTBOUND`, `INSUFFICIENT_INBOUND`, `PAYMENT_UNSUPPORTED`, `PAYMENT_NOT_ADMITTED`, `PAYMENT_NOT_SENT`, `OUTCOMES_UNDELIVERED`, `CHANNEL_BITCOIN_SHORT`, `PEER_CHANNEL_BITCOIN_SHORT`, `CHANNEL_PAYMENTS_FULL`, `CHANNEL_SETTLING`, `SPENDING_LIMIT`, `FEE_BUDGET_EXHAUSTED` |
| Backups and wallet settings | `ASSET_CHANNELS_OPEN`, from the host for an import over a channel and from the manager for a change that would take asset channels away from a wallet that has one |

The engine's `GET /balance` carries `assetChannelSats` and, while one is closing, `assetChannelClosingSats`: the bitcoin on this wallet's side of its asset channels, in neither `lightning` nor `total`. Both keys are absent on a wallet without asset channels and on Beignet 0.42.0.

- **Updating doberge.** `scripts/vendor-doberge.sh <doberge checkout> [commit]` rebuilds both tarballs from one commit and rewrites `vendor/SHA256SUMS` and `vendor/doberge.lock.json`; `--verify` rebuilds and compares. The adapter names the engine releases it was built for, and the image build fails if the bundled engine is outside that range, so an engine bump past it needs a doberge build for the new engine first.
- **A development engine.** `scripts/engine-prefix.sh <dir> [engine]` installs an engine and the vendored packages side by side, as the image does, and says whether assets are available on it.
- **End to end.** `scripts/assets-regtest/` drives a real manager and real daemons against a regtest chain and `tapd`.
