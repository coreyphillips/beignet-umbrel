import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePoll } from '../../hooks/usePoll.js';
import { useToast } from '../../components/Toast.jsx';
import { AmountField, Button, Card, Field, FeeField, Badge, Help, Segmented } from '../../components/ui.jsx';
import { fmtDuration, fmtSats, shortId } from '../../lib/format.js';
import { FEE_CAP_MULTIPLE } from '../../lib/fees.js';
import { formatInvoiceWarning } from '../../lib/hints.js';
import { TAP_NOT_PAYABLE_HERE, parsePayment } from '../../lib/payment-uri.js';
import { beginOwnPayment, endOwnPayment } from '../../lib/own-payments.js';
import {
	describeFallback,
	describeFunding,
	describeUnknown,
	fallbackRecord,
	idempotencyKey,
	persistFallback,
	sendDirectFunding
} from '../../lib/direct-funding.js';
import { BLOCKS_PAY, explainNoRoute, isNoRouteFailure, noRouteLookups } from '../../lib/no-route.js';
import { LiveFundingSteps } from '../../components/FundingSteps.jsx';
import { useQuote } from '../../hooks/useQuote.js';
import AddressSend from './lfbw/AddressSend.jsx';
import { arrivingFundsNote, lfbwStatus } from '../../lib/lfbw.js';
import { channelSendableSats } from '../../lib/sendable.js';
import { useSettledRefusal } from '../../hooks/useSettledRefusal.js';
import { LnurlAuth, LnurlFrom, LnurlSuccess, LnurlWithdraw, lnurlInvoice } from '../../components/Lnurl.jsx';
import { usePubkyLookup } from '../../hooks/usePubkyLookup.js';
import { manager, walletApi } from '../../api.js';
import { bitcoinChannels } from '../../lib/channels.js';
import { heldReason, isHeldChannel } from '../../lib/held-channel.js';

// Headroom over the quoted routing fee when a payment is held to its estimate,
// the same figure the shared wallet client uses.
const LIGHTNING_FEE_HEADROOM_SATS = 10;

// beignet 0.6.0 pays during splices: the daemon marks each channel with
// htlcUsable, true for NORMAL and for a channel mid-splice that carries
// payments through its confirmation window. Older daemons lack the flag, so
// NORMAL remains the fallback.
const usable = (c) => c.htlcUsable ?? c.state === 'NORMAL';

const EMPTY_ONCHAIN = { input: '', request: null, amount: '', feeRate: '', maxMode: false };

// What a pasted string is, in the words the hand-off line uses for the rail it goes to.
const LIGHTNING_KINDS = new Set(['bolt11', 'bolt12', 'lnurl', 'pubky']);

export default function SendTab({ id, api, info, rec, tick, bump, lastReceive, route, go }) {
	// A lightning-first wallet's balance lives in its channel, so Lightning is
	// the rail it opens on; "send to an address" is a splice-out of that channel.
	const isLfbw = !!rec?.lfbw?.enabled;
	const [mode, setMode] = useState(isLfbw ? 'lightning' : 'onchain');
	// The whole of the on-chain form lives here rather than in the card below,
	// because the card is unmounted every time the rail pill is touched, and what
	// is pasted into one box regularly belongs to the other. A Lightning invoice
	// in the on-chain box is not a mistake to correct, it is a payment on the
	// other rail, and moving it there is the whole of the correction.
	//
	// Only the box was lifted before, and the URI it held had already been
	// stripped to a bare address, so a trip through the Lightning pill and back
	// came home to the payee's address with their figure, their message and the
	// request note silently gone. That reads as a ready-to-send payment to the
	// right person for the wrong amount, which is worse than an empty form.
	const [onchain, setOnchain] = useState(EMPTY_ONCHAIN);
	const patchOnchain = useCallback((next) => setOnchain((o) => ({ ...o, ...next })), []);
	const [lnInput, setLnInput] = useState('');
	// What the destination card is handed when the form moves a string to the rail
	// it belongs on: a line saying why it moved, the payee's figure when the
	// invoice itself names none, and a fresh identity each time so the card knows
	// to take the caret.
	const [arrival, setArrival] = useState(null);
	const { data: channels } = usePoll(() => api.get('/channels').then(bitcoinChannels).catch(() => null), 15000, [id, tick]);
	// splicingOnly covers the rare parked splice (e.g. taproot), where "open a
	// channel first" would still be the wrong message.
	const splicingOnly = channels
		? channels.length > 0 &&
		  !channels.some(usable) &&
		  channels.some((c) => c.state === 'SPLICING')
		: false;
	const canLightning =
		!rec?.onchainOnly &&
		(channels ? channels.some(usable) : (info?.channelCount ?? 0) > 0);
	// With nothing else to send from, a channel on hold is the reason, and not that there is none.
	const onHold = channels && !canLightning && !splicingOnly ? channels.find(isHeldChannel) : null;
	const notYet = splicingOnly ? 'A splice is confirming' : onHold ? 'Your channel is on hold' : isLfbw ? 'Nothing to send yet' : 'Open a channel first';

	// Demote to the on-chain rail only once the channel list has answered:
	// before it loads canLightning reads false for every wallet, and a
	// lightning-first wallet that opened on its Lightning rail would be
	// parked on the address rail with nothing to flip it back.
	useEffect(() => {
		if (channels && !canLightning && mode !== 'onchain') setMode('onchain');
	}, [channels, canLightning, mode]);
	// A lightning-first wallet has no keysend card: it is an apparatus of the
	// Advanced view, and the pill row below does not offer it.
	useEffect(() => {
		if (isLfbw && mode === 'keysend') setMode('lightning');
	}, [isLfbw, mode]);

	// Handing a payment string to the rail it belongs on. The refusal is a return
	// value rather than a thrown error: with no channel open there is nowhere for
	// an invoice to go, and the card that took the paste is the one that has to
	// say so.
	//
	// Moving a string to where it belongs is the flow this form exists for, and it
	// used to be the one moment the form said nothing: the card silently became
	// the other card, the pill moved, the text turned up in a different input, and
	// focus was not moved to the destination but lost outright, so the next Tab
	// restarted at the top of the page. Every hand-off now arrives with a line
	// saying why, and the caret follows the text.
	//
	// `amountSats` is the payee's own figure off a unified request, for the case
	// where the request names an amount and the invoice it carries does not, which
	// is the ordinary shape of a unified QR. Dropping it here left the payer to
	// remember a number the form had just been told, having gone to the trouble of
	// refusing outright when the two disagree.
	const toLightning = useCallback(
		(text, { amountSats = null, note = null } = {}) => {
			// Nothing is handed over without a string to hand over. Called with an
			// absent one this used to pass undefined straight through: the textarea's
			// value became undefined and the on-chain box was wiped, losing a payable
			// request to a button click. An offer reaches here as its own string now,
			// so it travels the same route an invoice does.
			if (!text) return false;
			if (!canLightning) return false;
			setLnInput(text);
			setArrival({ rail: 'lightning', note, amountSats, invoice: text });
			patchOnchain({ input: '' });
			setMode('lightning');
			return true;
		},
		[canLightning, patchOnchain]
	);
	const toOnchain = useCallback(
		(text, { note = null } = {}) => {
			if (!text) return false;
			patchOnchain({ ...EMPTY_ONCHAIN, input: text });
			setArrival({ rail: 'onchain', note, amountSats: null });
			setLnInput('');
			setMode('onchain');
			return true;
		},
		[patchOnchain]
	);

	// Something pasted into the command palette, to be paid from here. It lands
	// in the box its rail reads, once the channels have said whether there is a
	// Lightning rail at all; with none, the on-chain box takes it and says what
	// it is. It is taken once: the address it came with is left clean behind it,
	// so a look at another tab and back does not fill the form in again.
	const handed = route?.state?.pay || null;
	const taken = useRef(null);
	useEffect(() => {
		if (!handed) {
			taken.current = null;
			return;
		}
		if (taken.current === handed) return;
		const lightning = !rec?.onchainOnly && LIGHTNING_KINDS.has(parsePayment(handed, { network: rec?.network }).kind);
		if (lightning && !channels) return;
		taken.current = handed;
		if (!lightning || !toLightning(handed)) toOnchain(handed);
		go?.('send', { replace: true });
	}, [handed, channels, rec, toLightning, toOnchain, go]);

	// An on-chain only wallet has one rail, so there is no rail to pick and no
	// pill row to say so with. The on-chain card alone is the whole tab.
	if (rec?.onchainOnly) {
		return (
			<OnChain
				id={id}
				api={api}
				info={info}
				rec={rec}
				bump={bump}
				state={onchain}
				patch={patchOnchain}
				arrival={arrival?.rail === 'onchain' ? arrival : null}
				onLightning={toLightning}
				canLightning={false}
			/>
		);
	}

	return (
		<div>
			<Segmented
				id="send-mode"
				value={mode}
				// Choosing a rail is not being handed one, so the line explaining the
				// last hand-off is retired here rather than shown again on arrival.
				onChange={(next) => {
					setArrival(null);
					setMode(next);
				}}
				options={
					isLfbw
						? [
								['lightning', 'Lightning', !canLightning, notYet],
								['onchain', 'Bitcoin address']
						  ]
						: [
								['onchain', 'On-chain'],
								['lightning', 'Lightning', !canLightning, notYet],
								['keysend', 'Keysend', !canLightning, notYet]
						  ]
				}
			/>
			{channels && !canLightning && (
				<div className="info-note" style={{ marginBottom: 14 }}>
					{splicingOnly
						? 'Your channel is mid-splice. Its funds are safe, and Lightning payments resume when the splice transaction confirms and locks.'
						: onHold
						? heldReason(onHold, isLfbw ? 'Advanced view, Channels' : 'Channels tab')
						: isLfbw
						? 'Nothing to send yet. Deposit bitcoin or receive a Lightning payment on the Receive tab, and your channel appears by itself.'
						: 'Lightning payments need an open channel. Open one in the Channels tab.'}
				</div>
			)}
			{mode === 'onchain' && isLfbw && (
				<AddressSend
					id={id}
					api={api}
					rec={rec}
					channels={channels}
					bump={bump}
					state={onchain}
					patch={patchOnchain}
					onLightning={toLightning}
				/>
			)}
			{mode === 'onchain' && !isLfbw && (
				<OnChain
					id={id}
					api={api}
					info={info}
					rec={rec}
					bump={bump}
					state={onchain}
					patch={patchOnchain}
					arrival={arrival?.rail === 'onchain' ? arrival : null}
					onLightning={toLightning}
					canLightning={canLightning}
				/>
			)}
			{mode === 'lightning' && (
				<Lightning
					id={id}
					api={api}
					rec={rec}
					info={info}
					channels={channels}
					bump={bump}
					lastReceive={lastReceive}
					value={lnInput}
					onChange={setLnInput}
					arrival={arrival?.rail === 'lightning' ? arrival : null}
					onOnchain={toOnchain}
					onLightning={toLightning}
				/>
			)}
			{mode === 'keysend' && <Keysend api={api} channels={channels} bump={bump} />}
		</div>
	);
}

function OnChain({ id, api, info, rec, bump, state, patch, arrival, onLightning, canLightning }) {
	const toast = useToast();
	// Everything the form has to survive a trip through the rail pill, held by the
	// parent. `request` is what was read out of a pasted payment request, kept so
	// the form can show the payee's own numbers back to them and hold itself to
	// them.
	const { input: value, request, amount, feeRate, maxMode } = state;
	const address = value;
	const setAmount = (v) => patch({ amount: v });
	const setFeeRate = (v) => patch({ feeRate: v });
	const setMaxMode = (v) => patch({ maxMode: v });
	const setRequest = (v) => patch({ request: v });
	const onChange = (v) => patch({ input: v });
	const [dest, setDest] = useState('custom');
	const [focused, setFocused] = useState(false);
	const [fetchingAddr, setFetchingAddr] = useState(false);
	const [busy, setBusy] = useState(false);
	const [txid, setTxid] = useState('');
	const [note, setNote] = useState(null);
	// A pasted request may carry a direct-funding request from a beignet
	// wallet: paid that way, this transaction IS the recipient's channel
	// funding. On by default when present; the payer can decline it.
	const [directFunding, setDirectFunding] = useState(true);
	const [fundingResult, setFundingResult] = useState(null);
	// A direct funding that degraded into this payment. Kept on screen rather
	// than said once in a toast, and recorded against the transaction it became:
	// the reason lives in the daemon's answer to this call and nowhere else, and
	// what goes out instead is an ordinary send (umbrel #121).
	const [fellBack, setFellBack] = useState(null);
	// A direct funding whose answer never reached this page: still being asked
	// for ({ reason, waiting: true }), or given up on without paying anything.
	const [fundingUnknown, setFundingUnknown] = useState(null);
	// The request the latest direct funding paid, and which press of the button
	// that was, so its steps are shown with it and a second press asks afresh.
	const [stepsFor, setStepsFor] = useState(null);
	// The line the hand-off left, and the field the caret is owed.
	const [arrived, setArrived] = useState(arrival?.note ?? null);
	const inputRef = useRef(null);
	const { data: fees } = usePoll(() => api.get('/fees/estimates').catch(() => null), 30000, []);
	const { data: wallets } = usePoll(() => manager.listWallets().catch(() => []), 15000, []);
	const { data: utxos } = usePoll(() => api.get('/utxos').catch(() => null), 30000, [id]);

	const others = (wallets || []).filter(
		(w) => w.id !== id && w.status === 'running' && w.network === rec?.network
	);
	const balance = info?.onchainBalanceSats;
	const effRate = parseInt(feeRate, 10) || fees?.normal || null;
	const typed = parseInt(amount, 10) || 0;

	// Anything can be pasted into the recipient box: a bare address, a payment
	// request with an amount and a message attached, an invoice meant for the
	// other rail. Reading it costs nothing and happens on every change rather
	// than on paste alone, so typing and pasting behave identically.
	const parsed = useMemo(() => parsePayment(value, { network: rec?.network }), [value, rec?.network]);
	const mayRefuse = useSettledRefusal(value, focused);

	// A pubky is looked up rather than paid: what it publishes comes back as one
	// unified request (address, direct funding, Lightning), which replaces it in
	// the box and is read from there like any pasted request. Lightning alone
	// goes to the Lightning card.
	const pubkyRead = usePubkyLookup(id, parsed.kind === 'pubky' ? parsed.pubky : null, rec?.network);
	useEffect(() => {
		const r = pubkyRead.request;
		if (!r) return;
		if (r.address) {
			onChange(r.text);
			setArrived(`Read from ${pubkyRead.who}'s payment details.`);
			return;
		}
		if (onLightning(r.lightning, { note: `Read from ${pubkyRead.who}'s payment details. They take Lightning only, so it was moved here.` })) {
			return;
		}
		setNote({
			tone: 'error',
			text: rec?.onchainOnly
				? `${pubkyRead.who} takes Lightning only, and this wallet is on-chain only, so it cannot pay them. Lightning can be switched on in the wallet's Edit dialog.`
				: `${pubkyRead.who} takes Lightning only, and this wallet has no channel to pay them with yet.`
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [pubkyRead.request]);

	// The amount, the fee and the Send button mean nothing until there is a
	// destination, so the card opens on the destination alone and grows the rest
	// once an address or a request has been read. It stays open while that
	// address is being edited, when the box is briefly unreadable, so the fields
	// do not blink out under the payer mid-keystroke; only an empty box closes it.
	const [expanded, setExpanded] = useState(parsed.kind === 'onchain');
	useEffect(() => {
		if (parsed.kind === 'onchain') setExpanded(true);
		else if (parsed.kind === 'empty') setExpanded(false);
	}, [parsed.kind]);

	// The two ways a payee's amount stops binding this form, which are not the
	// same thing and must not be treated as one.
	//
	// The user takes the amount over by typing or dragging: the figure stands, it
	// is simply theirs now, so only the request's claim on it is released. The
	// payee's figure is kept rather than erased, because the moment the two part
	// company is the moment it is worth saying what was asked for.
	const releaseAmount = () => {
		if (request && !request.amountTaken) setRequest({ ...request, amountTaken: true });
	};
	// The request itself goes away, because the box no longer holds the address
	// it named. Then its amount goes with it. Leaving the number behind is what
	// turns a refused "asks for more than you have" into an armed sweep: the
	// guard below only watches amounts it knows came from a request, and the
	// fallback below that only arms on amounts it thinks the user typed. An
	// orphaned figure moves from one to the other without anyone touching it.
	const dropRequest = () => {
		if (request && !request.amountTaken && request.amountSats != null) setAmount('');
		setRequest(null);
	};

	// The box is rewritten to the plain address the moment a paste is understood,
	// which runs this effect a second time over a string that has nothing left to
	// say: no scheme, no parameters, no repairs to report. What was read out of
	// the original paste is still the answer for the address now in the box, so
	// the echo of our own rewrite is skipped rather than allowed to erase it.
	// Without this every warning about the paste is cleared before it is painted.
	const rewritten = useRef(null);

	useEffect(() => {
		const echo = rewritten.current;
		rewritten.current = null;
		if (echo !== null && echo === value) return;
		// Whatever is in the box now is what the form is about, so a request read
		// out of a previous paste stops applying here, before anything else, and
		// its amount and its message go with it.
		//
		// An unreadable string is the exception. Half an address is what a field
		// holds while it is being edited, and dropping the request over it would
		// mean a stray keystroke in the middle of a long address quietly discarded
		// what the payee asked for. The request is held until the box holds a
		// different address, or nothing at all.
		if (parsed.kind === 'empty' || parsed.kind === 'bolt11' || parsed.kind === 'bolt12') dropRequest();
		// An invoice or an offer belongs on the other rail, and the hand-off has a
		// second trigger of its own, so it lives in its own effect below. An offer
		// used to be answered here instead, with a note sending the payer to the
		// Offers tab, because that was the only place that could pay one. The
		// Lightning card takes both now, so an offer is moved across like anything
		// else rather than being described and left where it landed.
		if (parsed.kind === 'bolt11' || parsed.kind === 'bolt12') return;
		if (parsed.kind === 'invalid') {
			// The refusal is rendered straight from the parse rather than stored,
			// because it has to be held back while the field is still being typed
			// into, and a note in state cannot be un-said. The request is kept: half
			// an address is what a field holds while it is being edited.
			setNote(null);
			return;
		}
		if (parsed.kind !== 'onchain') {
			setNote(null);
			return;
		}
		setNote(
			parsed.warnings.length > 0
				? { tone: 'info', text: parsed.warnings.map((w) => w.message).join(' ') }
				: null
		);
		// The box is made to hold the address the parser settled on, whatever
		// arrived. That is the string this form reasons about, the string the notes
		// above describe, and the string that goes to the daemon, and the three
		// being one string is the whole point: a note saying the full stop was
		// dropped, over a field that still holds it, is a note about money that is
		// not true. Doing it for every reading rather than for requests alone also
		// strips the scheme and the parameters, which the daemon's send has no
		// place for and reports as a fee error deep inside transaction building.
		if (value !== parsed.address) {
			rewritten.current = parsed.address;
			onChange(parsed.address);
		}
		if (!parsed.isRequest) {
			// A request goes on applying while the box still holds the address it
			// named, and stops the moment it does not.
			if (request && request.address !== parsed.address) dropRequest();
			return;
		}
		setRequest({
			address: parsed.address,
			amountSats: parsed.amountSats,
			amountTaken: false,
			message: parsed.message || parsed.label,
			lightning: parsed.lightning,
			funding: parsed.funding || null
		});
		// The payee's amount is not a preference for the form to reinterpret, so
		// it is set directly rather than through setAmountManually, which would
		// press Max the moment the request happened to ask for the whole balance.
		// It replaces whatever the field held outright: a figure left over from
		// the last request belongs to the last payee, not to this one.
		setMaxMode(false);
		setAmount(parsed.amountSats != null ? String(parsed.amountSats) : '');
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [parsed]);

	// Handing an invoice to the rail it belongs on.
	//
	// Separate from the reading above because it has a second trigger. On a wallet
	// with no usable channel the invoice sits here under "no channel to pay it
	// with yet", and that refusal was true when it was made: a splice locks, or an
	// open confirms, the fifteen second poll picks it up, the Lightning pill
	// enables, and nothing moves the invoice. The refusal is left standing as a
	// fact and the payer has to work out for themselves that re-pasting will do
	// it. `onLightning` changes identity with `canLightning`, so listing it here
	// is what makes a change in channel state re-run the hand-off.
	useEffect(() => {
		if (parsed.kind !== 'bolt11' && parsed.kind !== 'bolt12' && parsed.kind !== 'lnurl') return;
		const isOffer = parsed.kind === 'bolt12';
		const what =
			parsed.kind === 'lnurl'
				? parsed.lightningAddress
					? 'a Lightning address'
					: 'an LNURL'
				: isOffer
				? 'a BOLT12 offer'
				: 'a Lightning invoice';
		const text = parsed.kind === 'lnurl' ? parsed.input : isOffer ? parsed.offer : parsed.invoice;
		if (
			onLightning(text, {
				note: `That is ${what}, so it was moved here from the on-chain form.`
			})
		) {
			return;
		}
		setNote({
			tone: 'error',
			text: rec?.onchainOnly
				? `That is ${what}, and this wallet is on-chain only, so it cannot pay it. Lightning can be switched on in the wallet's Edit dialog.`
				: `That is ${what}, and this wallet has no channel to pay it with yet. It stays here, and moves across on its own once a channel is usable.`
		});
	}, [parsed, onLightning]);

	// The hand-off that brought us here has a line to say and a caret to place.
	// Without this the text simply appeared in a different form under a different
	// title with nothing said, which reads as the page having glitched, and
	// document.activeElement was BODY: focus was not moved to the destination, it
	// was lost, so the next Tab restarted at the top of the page.
	useEffect(() => {
		if (!arrival) return;
		setArrived(arrival.note);
		inputRef.current?.focus();
	}, [arrival]);

	// What this transaction really costs, from the wallet, which is the only place
	// that knows. The fee turns on which UTXOs coin selection picks, on their
	// script types and on whether change is needed, so it is asked for rather than
	// guessed at, and asked for again whenever the amount, the rate or the mode
	// changes. The destination is part of the question: paying a taproot address
	// costs more than paying a P2WPKH one.
	const { quote } = useQuote(
		api,
		{
			// The address the parser settled on, never the raw box: a half typed
			// string is not a destination to price, and the price turns on the
			// destination's script type.
			address: parsed.kind === 'onchain' ? parsed.address : undefined,
			// A probe of 1 sat when nothing is typed yet: the ceiling of the amount
			// slider is the balance less the fee, so there has to be a fee before
			// there is a slider to type into. The wallet consolidates its UTXOs, so
			// the fee does not turn on the amount, and this re-quotes as it changes.
			amountSats: maxMode ? undefined : typed || 1,
			satsPerVbyte: effRate || undefined,
			max: maxMode
		},
		balance > 0 && effRate > 0
	);

	// A sweep spends everything and needs no change output, so it is smaller, pays
	// less, and sends more than any ordinary payment can. The wallet works out that
	// amount exactly; it is not balance minus a guess.
	const sweepAmount = maxMode ? (quote?.maxSendSats ?? null) : null;
	const feeSats = quote?.feeSats ?? null;
	const vsize = quote?.vsize ?? null;

	// The most an ordinary payment can send: everything the fee leaves behind.
	const ordinaryMax =
		balance != null && feeSats != null ? Math.max(0, balance - feeSats) : 0;

	// Pressing Max asks a new question, and the answer takes a moment to come back.
	// The range must not collapse to nothing while it does: a slider that drops to
	// zero mid-drag hands back a zero, which reads as "the user asked for nothing"
	// and knocks Max straight off again. Hold the last ceiling until the real one
	// arrives; it is a few hundred sats out for one frame, and never zero.
	const sliderMax = maxMode ? sweepAmount ?? ordinaryMax : ordinaryMax;

	// In max mode the amount is derived, never stored: storing it would freeze the
	// number taken at the moment Max was pressed, and it would then disagree with
	// the fee rate the payment actually goes out at.
	const shownAmount = maxMode
		? String(sweepAmount ?? ordinaryMax)
		: amount;
	const amountNum = maxMode ? sweepAmount || 0 : typed;

	// The one rule the form holds to: amount + fee never exceeds the balance. It is
	// enforced by refusing input that would break it rather than by accepting the
	// input and complaining afterwards, so the form is never in a state that cannot
	// be broadcast.
	//
	// The fee is the transaction's size times the rate, and the size is the quote's,
	// not an approximation of it. Sweeping has no amount to leave room for, only the
	// fee itself; otherwise the fee may grow into the gap between the amount and the
	// balance, and no further.
	const affordableRate =
		balance == null || !vsize
			? 0
			: maxMode
			? Math.floor(balance / vsize)
			: Math.floor(Math.max(0, balance - typed) / vsize);

	// Where the slider *ends*, which is a different question. A slider has to stop
	// somewhere, and a few times the fast estimate is a sane place for it, but that
	// is a convenience and not a rule: type 200 and the range grows to meet you,
	// rather than the form pretending 200 is not a fee rate. Affordability still
	// binds, because that one is arithmetic.
	const typedRate = parseInt(feeRate, 10) || 0;
	const feeMax = Math.max(
		1,
		Math.min(
			Math.max(fees?.fast ? fees.fast * FEE_CAP_MULTIPLE : 100, typedRate),
			affordableRate || Infinity
		)
	);

	// Reaching the top of the amount range means "everything", which is what Max is,
	// so arriving there presses it rather than leaving a number that Max would beat.
	// Coming back down leaves max mode, clamped to what an ordinary payment can send.
	const setAmountManually = (val) => {
		// Touching the amount takes it back from the request: from here on it is
		// the user's number, and the form treats it as one.
		releaseAmount();
		const next = parseInt(val, 10) || 0;
		if (maxMode) {
			// Still waiting on the sweep's own figure: nothing said now is a real
			// choice of amount, so it must not be taken as one.
			if (sweepAmount == null) return;
			if (next >= sweepAmount) return; // still at the top
			setMaxMode(false);
			setAmount(String(Math.min(next, ordinaryMax)));
			return;
		}
		if (ordinaryMax > 0 && next >= ordinaryMax) {
			setMaxMode(true);
			return;
		}
		setAmount(val);
	};

	// A fee the balance cannot cover alongside the amount is not accepted. Anything
	// it can cover is, however large, and the slider stretches to show it. An empty
	// field means "let the wallet pick" and always passes.
	const setFeeRateManually = (val) => {
		const next = parseInt(val, 10) || 0;
		if (affordableRate > 0 && next > affordableRate) return;
		setFeeRate(val);
	};

	// A request for more than the wallet holds is refused rather than reshaped.
	// The fallback below turns an unaffordable amount into a sweep, which is the
	// right answer when the number was the user's own reach for "everything", and
	// the wrong one when it is a payee's figure: a sweep pays a different amount
	// than was asked for, and the payment would be short.
	// The balance alone settles it before the quote lands, and the quote sharpens
	// it once it has: waiting for a fee to say "this is more than you have" would
	// leave the button live in the meantime.
	// The payee's figure while it still binds. Once the user has chosen their own
	// it is theirs, and the request's is kept only to be shown back to them.
	const requestedAmount = request && !request.amountTaken ? request.amountSats ?? null : null;
	const requestTooLarge =
		requestedAmount != null &&
		balance != null &&
		(requestedAmount > balance || (feeSats != null && requestedAmount > ordinaryMax));

	// Lowering the fee rate is only a remedy while the shortfall is smaller than
	// the fee, and the smallest fee this transaction can pay is its own size at
	// one sat per vbyte. Offering the slider to someone short a hundred and forty
	// five million sats, against a fee line reading three thousand, costs them a
	// detour to learn nothing.
	const feeCouldClose =
		requestTooLarge && vsize != null && balance != null && requestedAmount <= balance - vsize;

	// A balance that drops, or a fee that climbs, can still strand an amount that
	// was affordable when it was entered. Rather than leave the form unsendable,
	// fall back to sweeping, which is what the amount was reaching for.
	const stranded =
		!maxMode &&
		requestedAmount == null &&
		typed > 0 &&
		balance != null &&
		feeSats != null &&
		typed + feeSats > balance;
	useEffect(() => {
		if (stranded) setMaxMode(true);
	}, [stranded]);

	// Offering to sweep is good advice for someone reaching for everything they
	// have, and bad advice when a payee named the figure: sweeping would pay a
	// different amount than was asked for.
	const nearMax =
		!maxMode && requestedAmount == null && amountNum > 0 && balance != null && feeSats != null &&
		amountNum >= balance - feeSats * 2;

	// The payable string a unified request carries alongside the address, whichever
	// of the two it turned out to be. The Lightning card takes both, so an offer is
	// offered across with the same button an invoice gets rather than being named
	// and left with nowhere to go.
	const carriedIsOffer = request?.lightning?.kind === 'bolt12';
	const carriedIsLnurl = request?.lightning?.kind === 'lnurl';
	const carried = !request?.lightning
		? null
		: carriedIsOffer
		? request.lightning.offer
		: carriedIsLnurl
		? request.lightning.input
		: request.lightning.invoice;
	const carriedName = carriedIsOffer ? 'BOLT12 offer' : carriedIsLnurl ? 'Lightning address' : 'Lightning invoice';

	const onDest = async (val) => {
		setDest(val);
		if (val === 'custom') {
			onChange('');
			return;
		}
		setFetchingAddr(true);
		try {
			const r = await walletApi(val).post('/address/new', {});
			onChange(r.address);
		} catch (e) {
			toast(`Could not get address: ${e.message}`, 'error');
			setDest('custom');
		} finally {
			setFetchingAddr(false);
		}
	};

	// A direct funding spends a whole coin into the recipient's channel, so it
	// takes a fixed amount, never a sweep.
	const funding = request?.funding || null;
	const payDirect = !!funding && directFunding && !maxMode;

	// The daemon can start connecting to the recipient's node the moment the
	// request is read, so a slow dial (Tor) is not waiting in front of the
	// exchange once Send is pressed. It spends and records nothing, and a send
	// joins the dial in progress. Nothing here depends on the answer: an engine
	// without the route, or a request it refuses, is left for the send to say.
	useEffect(() => {
		if (!funding || !directFunding) return;
		api.post('/direct-funding/prepare', { request: funding.envelope }).catch(() => {});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [funding?.envelope, directFunding]);

	// Written once the payment it became is known, because the transaction id is
	// what ties the reason to a row in Activity. A manager that will not take it
	// changes nothing about the payment: the note stays on screen, which is
	// where the answer used to end anyway.
	const noteFallback = (record) =>
		persistFallback(record, (entry) => manager.recordDirectFundingFallback(id, entry));

	const send = async () => {
		setBusy(true);
		setTxid('');
		setFundingResult(null);
		setFellBack(null);
		setFundingUnknown(null);
		setStepsFor(payDirect && funding.requestId ? { requestId: funding.requestId, attempt: Date.now() } : null);
		let fallback = null;
		try {
			if (payDirect) {
				// The daemon rejects only before our witness leaves the device. A
				// rejection, or a status from before that point, is the one place a
				// plain send may follow; anything later is a payment out of our
				// hands, shown as it stands, because a plain send after it would
				// pay the recipient twice. A lost answer is neither, so it is asked
				// for again, and nothing is paid while it is unknown.
				const body = { request: funding.envelope, amountSats: parseInt(amount, 10), feeHeadroomSats: 1000 };
				const headers = { 'X-Idempotency-Key': idempotencyKey() };
				const outcome = await sendDirectFunding(() => api.post('/direct-funding/send', body, { headers }), {
					onUnknown: ({ reason }) => setFundingUnknown({ reason, waiting: true })
				});
				setFundingUnknown(null);
				if (outcome.kind === 'unknown') {
					setFundingUnknown({ reason: outcome.reason, waiting: false });
					toast('No answer from the wallet about the direct funding; nothing was paid to the address.', 'error');
					return;
				}
				if (outcome.kind === 'sent') {
					setFundingResult(outcome);
					toast(outcome.failed ? describeFunding(outcome) : 'Sent as direct funding', outcome.failed ? 'error' : 'success');
					setAmount('');
					setRequest(null);
					setNote(null);
					if (dest !== 'custom') setDest('custom');
					bump();
					return;
				}
				if (funding.iroh) {
					toast(`Direct funding declined (${outcome.reason}). To pay the address, uncheck Pay as direct funding and send again.`, 'error');
					return;
				}
				fallback = fallbackRecord(outcome.reason, {
					funding,
					address: parsed.address,
					amountSats: parseInt(amount, 10)
				});
				setFellBack({ ...fallback, pending: true });
				toast(`Direct funding not taken (${outcome.reason}); paying the address instead.`, 'info');
			}
			// What was read, not what was typed. The box is kept canonical above, so
			// the two agree; posting the parsed address is what makes that a
			// guarantee rather than an arrangement, since this is the last place the
			// two could ever part company.
			const base = { address: parsed.address };
			const rate = parseInt(feeRate, 10);
			if (rate > 0) base.satsPerVbyte = rate;
			const r = maxMode
				? await api.post('/send-max', base)
				: await api.post('/send', { ...base, amountSats: parseInt(amount, 10) });
			setTxid(r.txid);
			if (fallback) setFellBack(await noteFallback({ ...fallback, txid: r.txid || null }));
			setMaxMode(false);
			setAmount('');
			setRequest(null);
			setNote(null);
			if (dest !== 'custom') setDest('custom');
			toast('Sent', 'success');
			bump();
		} catch (e) {
			// No payment to attach it to, so nothing in Activity will ever show
			// this one. It is still the answer to why the direct funding did not
			// happen, and the log keeps it.
			if (fallback) setFellBack(await noteFallback({ ...fallback, error: e.message }));
			toast(e.message, 'error');
		} finally {
			setBusy(false);
		}
	};

	return (
		<Card title="Send on-chain">
			<div className="wallet-meta" style={{ marginBottom: 12 }}>
				Available: {fmtSats(balance)}
			</div>
			{others.length > 0 && (
				<Field label="Send to">
					<select value={dest} onChange={(e) => onDest(e.target.value)}>
						<option value="custom">Custom address</option>
						{others.map((w) => (
							<option key={w.id} value={w.id}>
								{w.name} ({w.network})
							</option>
						))}
					</select>
				</Field>
			)}
			<Field
				label="Recipient address or payment request"
				hint={
					parsed.kind === 'onchain' && !parsed.isRequest && parsed.addressType
						? `${parsed.addressType} address.`
						: undefined
				}
			>
				<input
					ref={inputRef}
					value={address}
					onChange={(e) => {
						onChange(e.target.value);
						setArrived(null);
						if (dest !== 'custom') setDest('custom');
					}}
					onFocus={() => setFocused(true)}
					onBlur={() => setFocused(false)}
					placeholder={fetchingAddr ? 'Fetching address…' : 'bc1… or bitcoin:bc1…?amount=…'}
				/>
			</Field>
			{arrived && (
				<div className="info-note" role="status">
					{arrived}
				</div>
			)}
			{parsed.kind === 'invalid' && mayRefuse && (
				<div className="error-note" role="alert">
					{parsed.message}
				</div>
			)}
			{parsed.kind === 'tap' && (
				<div className="error-note" role="alert" data-testid="send-tap-refusal">
					{TAP_NOT_PAYABLE_HERE}
				</div>
			)}
			{parsed.kind === 'pubky' && pubkyRead.looking && (
				<div className="wallet-meta" role="status">
					Reading {pubkyRead.who}'s payment details…
				</div>
			)}
			{parsed.kind === 'pubky' && pubkyRead.error && (
				<div className="error-note" role="alert">
					{pubkyRead.error}
				</div>
			)}
			{note && (
				<div
					className={note.tone === 'error' ? 'error-note' : 'info-note'}
					role={note.tone === 'error' ? 'alert' : 'status'}
				>
					{note.text}
				</div>
			)}
			{/* While the box holds something unreadable, that is the only thing worth
			    saying about it. The request is still held, and says its piece again
			    as soon as the address is back. */}
			{request && parsed.kind === 'onchain' && (
				<div className="info-note" role="status">
					Read from a payment request
					{request.amountSats != null ? `, which asks for ${fmtSats(request.amountSats)}` : ''}.
					{/* The one moment worth saying the payee's figure out loud is the
					    moment you are about to pay something else, and that used to be
					    exactly when it disappeared, leaving a note with no content. */}
					{request.amountTaken && request.amountSats != null
						? ' You have changed the amount.'
						: ''}
					{request.lightning && canLightning ? ` It also carries a ${carriedName}.` : ''}
					{carried && canLightning && (
						<div className="center-actions">
							<Button
								className="sm"
								onClick={() =>
									onLightning(carried, {
										// The BIP21 amount binds both rails, which is why a request
										// whose two halves disagree is refused outright. Having gone
										// to that trouble, dropping the figure here whenever the
										// invoice is amountless, the ordinary shape of a unified QR,
										// left the payer to remember it.
										amountSats:
											request.lightning.amountSats == null ? request.amountSats : null,
										note:
											request.lightning.amountSats == null && request.amountSats != null
												? `That request also carried a ${carriedName}, so it was moved here. The ${
														carriedIsOffer ? 'offer' : carriedIsLnurl ? 'address' : 'invoice'
												  } names no amount, so the ${fmtSats(
														request.amountSats
												  )} the request asked for has been filled in below.`
												: `That request also carried a ${carriedName}, so it was moved here.`
									})
								}
							>
								Pay over Lightning instead
							</Button>
						</div>
					)}
				</div>
			)}
			{funding && parsed.kind === 'onchain' && (
				<>
					<div className="info-note" role="status">
						This request comes from a beignet wallet
						{funding.nodeId ? ` (node ${shortId(funding.nodeId)})` : ''}.
						{funding.iroh && !maxMode && directFunding ? ' Keep the receiving wallet online. If Iroh funding fails, the address will not be paid automatically.' : ''}
						{maxMode ? ' A direct funding takes a fixed amount, so it is off while Max is on.' : ''}
					</div>
					<label className="checkbox field">
						<input
							type="checkbox"
							checked={directFunding && !maxMode}
							disabled={maxMode}
							onChange={(e) => setDirectFunding(e.target.checked)}
						/>
						Pay as direct funding
						<Help>
							Paid as direct funding, your transaction becomes their Lightning channel funding in one
							step, with no deposit to move afterwards; the recipient's node signs a receipt for it.
						</Help>
					</label>
				</>
			)}
			{request?.message && (
				<div className="field">
					<span className="field-label">Message</span>
					{/* Static text rather than a readonly input. As an input it took
					    focus and turned its border orange like an active field, invited
					    an edit and then refused it, with nothing to tell it apart from
					    the editable fields above and below. */}
					<div className="static-value">{request.message}</div>
					<span className="field-hint">
						From the payment request. It is for your records, and does not travel with the
						transaction.
					</span>
				</div>
			)}
			{expanded && (
				<>
					<AmountField
						label="Amount (sats)"
						value={shownAmount}
						onChange={setAmountManually}
						max={sliderMax}
						isMax={maxMode}
						onMax={() => {
							// Pressing Max is choosing an amount, the same as typing one, so
							// the payee's figure stops binding here too. Otherwise the form
							// would sweep the wallet while still claiming to pay their sum.
							releaseAmount();
							// A plain value, not an updater: this setter patches the lifted
							// form state rather than calling React's, so an updater function
							// handed to it is stored as the value itself. A function is
							// truthy, so the form entered max mode with no way back out.
							setMaxMode(!maxMode);
						}}
						hint={
							maxMode
								? 'Sweeps the whole balance. The wallet works out the exact amount when it broadcasts, so this follows the fee rate you pick.'
								: 'The slider stops at the most you can send at this fee rate, so it leaves room for the fee.'
						}
					/>
					{requestTooLarge && parsed.kind === 'onchain' && (
						<div className="error-note" role="alert">
							This request asks for {fmtSats(requestedAmount)}, which is more than this wallet can send.{' '}
							{feeSats != null
								? `The most it can send at this fee rate is ${fmtSats(ordinaryMax)}, with the fee coming out of the rest. Ask for a smaller amount${
										feeCouldClose ? ', or lower the fee rate' : ''
								  }.`
								: `It holds ${fmtSats(balance)}. Ask for a smaller amount.`}
						</div>
					)}
					<FeeField
						label="Fee rate (sat/vB)"
						value={feeRate}
						onChange={setFeeRateManually}
						rate={effRate}
						max={feeMax}
						hint={
							maxMode
								? 'With Max on, raising the fee takes sats off the amount above, so the total never exceeds your balance.'
								: 'Stops where the fee would eat into the amount above. Lower the amount to raise it further, or leave empty to let the wallet pick.'
						}
					/>
					{fees && (
						<div className="preset-row" style={{ marginBottom: 14 }}>
							{[
								['Fast', fees.fast],
								['Normal', fees.normal],
								['Slow', fees.slow]
							].map(([label, rate]) => (
								<button
									key={label}
									type="button"
									className="btn sm"
									// A preset above the headroom would break the same rule the
									// slider is held to, so it is offered but not selectable.
									disabled={rate > feeMax}
									title={rate > feeMax ? 'Lower the amount to afford this fee rate' : undefined}
									onClick={() => setFeeRateManually(String(rate))}
								>
									{label} · {rate} sat/vB
								</button>
							))}
						</div>
					)}
					{feeSats != null && (
						<div className="wallet-meta" style={{ marginBottom: 12 }}>
							Fee: {fmtSats(feeSats)} at {effRate} sat/vB over {vsize} vB. This is what the
							transaction pays, not an estimate of it.
						</div>
					)}
					{nearMax && (
						<div className="info-note" style={{ marginBottom: 12 }}>
							This is close to your full balance. Use Max to sweep everything without leaving dust behind.
						</div>
					)}
					<Button
						variant="primary"
						busy={busy}
						onClick={send}
						// Nothing but a destination the parser could read goes to the daemon.
						// It refuses the rest anyway, but it refuses them from inside
						// transaction building, with a message about fees rather than about
						// the address, long after the note above said what was wrong.
						disabled={
							parsed.kind !== 'onchain' ||
							amountNum <= 0 ||
							balance === 0 ||
							fetchingAddr ||
							requestTooLarge
						}
					>
						{payDirect ? 'Pay as direct funding' : maxMode ? 'Send max' : 'Send'}
					</Button>
				</>
			)}
			{fundingUnknown && (
				<div className={fundingUnknown.waiting ? 'info-note' : 'error-note'} style={{ marginTop: 12 }} role="status">
					{describeUnknown(fundingUnknown)}
				</div>
			)}
			{fellBack && (
				<div className="info-note" style={{ marginTop: 12 }} role="status">
					{describeFallback(fellBack)}
					{fellBack.persisted === false && (
						<div role="alert">
							The fallback reason could not be saved to Activity. Keep this note for your records.
						</div>
					)}
				</div>
			)}
			{txid && (
				<div className="info-note" style={{ marginTop: 12 }}>
					Broadcast: <span className="mono">{txid}</span>
				</div>
			)}
			{fundingResult && (
				<div className={fundingResult.failed ? 'error-note' : 'info-note'} style={{ marginTop: 12 }} role="status">
					{describeFunding(fundingResult)}
					{fundingResult.txid && (
						<div>
							Transaction: <span className="mono">{fundingResult.txid}</span>
						</div>
					)}
					{fundingResult.receiptPreimageHex && (
						<div>
							Receipt: <span className="mono">{fundingResult.receiptPreimageHex}</span>
						</div>
					)}
				</div>
			)}
			{stepsFor && <LiveFundingSteps key={stepsFor.attempt} walletId={id} requestId={stepsFor.requestId} />}
		</Card>
	);
}

// Long enough that a typed invoice is not decoded character by character, short
// enough that a pasted one answers before the eye leaves the field.
const DECODE_DEBOUNCE_MS = 300;

function Lightning({ id, api, rec, info, channels, value, onChange, onOnchain, onLightning, arrival, bump, lastReceive }) {
	const toast = useToast();
	// The wallet's id under another name: the decode effect below numbers its
	// requests with a local `id` of its own.
	const walletId = id;
	// The other wallets on this Umbrel, offered as destinations the way the
	// on-chain card offers them: picking one asks it for an invoice, so paying a
	// sibling is not a trip to its Receive tab and back. An on-chain only wallet
	// has nothing to take a Lightning payment with, so it is left out.
	const [dest, setDest] = useState('custom');
	const [fetchingInvoice, setFetchingInvoice] = useState(false);
	const { data: wallets } = usePoll(() => manager.listWallets().catch(() => []), 15000, []);
	const others = (wallets || []).filter(
		(w) => w.id !== id && w.status === 'running' && w.network === rec?.network && !w.onchainOnly
	);
	// A lightning-first wallet often holds more than it can send: a deposit
	// confirming, a confirmed one waiting to move, a channel funding or a
	// splice not yet locked. The Overview tells them apart; this card reads
	// the same reduction so a payment above Can send says what is arriving
	// instead of failing at the daemon (umbrel #89).
	const isLfbw = !!rec?.lfbw?.enabled;
	const { data: lfbwData } = usePoll(
		async () => {
			if (!isLfbw) return null;
			const [balance, liquidity, utxos] = await Promise.all([
				api.get('/balance').catch(() => null),
				api.get('/liquidity').catch(() => null),
				api.get('/utxos').catch(() => null)
			]);
			return { balance, liquidity, utxos };
		},
		15000,
		[api, isLfbw]
	);
	const lfbwState = useMemo(
		() => (isLfbw && lfbwData ? lfbwStatus({ rec, info, channels, ...lfbwData }) : null),
		[isLfbw, lfbwData, rec, info, channels]
	);
	const [decoded, setDecoded] = useState(null);
	// What an LNURL-pay service sent back with a completed payment (LUD-09).
	const [success, setSuccess] = useState(null);
	const [estimate, setEstimate] = useState(null);
	// Why the estimate found no route, read from the wallet's own figures once
	// the daemon has said only that it did not.
	const [noRoute, setNoRoute] = useState(null);
	const [error, setError] = useState(null);
	const [decoding, setDecoding] = useState(false);
	const [amount, setAmount] = useState('');
	const [busy, setBusy] = useState(false);
	const [result, setResult] = useState(null);
	const [now, setNow] = useState(() => Date.now());
	const [focused, setFocused] = useState(false);
	const [arrived, setArrived] = useState(arrival?.note ?? null);
	// Only the newest decode may write its answer: a slow one must not overwrite
	// a fresher one that landed first.
	const latest = useRef(0);
	const latestEstimate = useRef(0);
	const inputRef = useRef(null);
	// An amount handed over with the invoice is the payee's own figure off the
	// request that carried it, not a leftover from a previous payee, so the
	// clearing in the decode effect below leaves it alone. Keyed to the invoice it
	// arrived with rather than consumed on first use: the effect that reads it is
	// run twice on mount under StrictMode, and anything a second identical run
	// could undo is a thing that works in production and not in development.
	const handover = arrival?.amountSats != null ? arrival : null;

	const parsed = useMemo(() => parsePayment(value, { network: rec?.network }), [value, rec?.network]);
	const invoice = parsed.kind === 'bolt11' ? parsed.invoice : null;
	const offer = parsed.kind === 'bolt12' ? parsed.offer : null;
	// An LNURL or a Lightning address is read by the manager rather than the
	// daemon, and once read it is paid from this same box like an amountless
	// invoice; a withdraw or login link shows its own panel instead.
	const lnurlInput = parsed.kind === 'lnurl' ? parsed.input : null;
	// The one string this card is about, whichever was pasted. All are paid
	// over Lightning from the same box: sending someone to another tab to pay
	// an offer was a redirect for a string that had already arrived somewhere it
	// could be paid.
	const payable = invoice ?? offer ?? lnurlInput;
	const mayRefuse = useSettledRefusal(value, focused);

	// A pubky pasted here: its offer (or invoice) is what this box pays. One
	// that publishes nothing for Lightning goes to the on-chain card with what
	// it does publish.
	const pubkyRead = usePubkyLookup(walletId, parsed.kind === 'pubky' ? parsed.pubky : null, rec?.network);
	useEffect(() => {
		const r = pubkyRead.request;
		if (!r) return;
		if (r.lightning && onLightning(r.lightning, { note: `Read from ${pubkyRead.who}'s payment details.` })) return;
		onOnchain(r.text, { note: `Read from ${pubkyRead.who}'s payment details. They take on-chain payments only, so it was moved here.` });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [pubkyRead.request]);

	// An on-chain address in the invoice box belongs on the other rail. A unified
	// request is the exception: it carries an invoice or an offer of its own, and
	// having been pasted into the Lightning box, that is the half the payer meant.
	// It is handed over the way "Pay over Lightning instead" hands it from the
	// on-chain card, with the request's own figure when the invoice names none.
	useEffect(() => {
		if (parsed.kind !== 'onchain') return;
		const carried = parsed.lightning;
		if (carried?.kind === 'lnurl') {
			onLightning(carried.input, {
				amountSats: parsed.amountSats,
				note: 'Read the Lightning address out of that payment request.'
			});
			return;
		}
		if (carried?.kind === 'bolt11' || carried?.kind === 'bolt12') {
			const isOffer = carried.kind === 'bolt12';
			const amountSats = carried.amountSats == null ? parsed.amountSats : null;
			const what = isOffer ? 'BOLT12 offer' : 'Lightning invoice';
			onLightning(isOffer ? carried.offer : carried.invoice, {
				amountSats,
				note:
					amountSats != null
						? `Read the ${what} out of that payment request. It names no amount, so the ${fmtSats(
								amountSats
						  )} the request asked for has been filled in below.`
						: `Read the ${what} out of that payment request.`
			});
			return;
		}
		onOnchain(value, {
			note: parsed.isRequest
				? 'That is an on-chain payment request, so it was moved here from the Lightning form.'
				: 'That is an on-chain address, so it was moved here from the Lightning form.'
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [parsed]);

	// The hand-off that brought us here has a line to say and a caret to place.
	useEffect(() => {
		if (!arrival) return;
		setArrived(arrival.note);
		inputRef.current?.focus();
	}, [arrival]);

	// Tidy what was pasted down to the invoice or offer itself: the lightning:
	// scheme and the capitals a QR code arrives in are not part of either.
	useEffect(() => {
		if (payable && value !== payable) onChange(payable);
	}, [payable, value, onChange]);

	// Reading an invoice, or an offer, is the daemon's job and it is asked as soon
	// as there is something to ask about. There is no Decode button: pressing one
	// to find out what you are about to pay is a step that only ever had one right
	// answer.
	useEffect(() => {
		if (!payable) {
			// Anything in flight belongs to a string that is no longer in the box.
			latest.current += 1;
			setDecoded(null);
			setEstimate(null);
			setNoRoute(null);
			setAmount('');
			setError(null);
			setDecoding(false);
			return () => {};
		}
		const id = ++latest.current;
		// The panel empties the moment the invoice changes, because everything in
		// it belongs to the invoice that has just left. Leaving the previous
		// amount, description, payee and expiry standing under a box that holds a
		// different invoice describes a payment nobody is about to make, and the
		// removal of the Decode button was the promise that what is on screen is
		// what you are about to pay.
		//
		// The payer's own amount goes with it. It was chosen for a different payee,
		// and carried over it arrives pre-filled against this one, looking exactly
		// as though this invoice had named it, with Pay enabled. One click then
		// sends a figure chosen for someone else.
		setDecoded(null);
		setEstimate(null);
		setNoRoute(null);
		setAmount(handover?.invoice === payable ? String(handover.amountSats) : '');
		setDecoding(true);
		setError(null);
		setResult(null);
		setSuccess(null);
		const timer = setTimeout(() => {
			(invoice
				? api.post('/invoice/decode', { bolt11: invoice })
				: offer
				? api.post('/offer/decode', { offer })
				: manager.lnurlResolve(walletId, lnurlInput).then(lnurlDecoded)
			)
				.then((d) => {
					if (id !== latest.current) return;
					setDecoded(d);
					setError(null);
				})
					// The daemon's refusal is shown as it was given. It reads the
					// string, so it is the one that knows what is wrong with it, and
					// from beignet 0.8.1 a bad offer or invoice comes back as a typed
					// 400 carrying the parser's own reason. A generic message means a
					// genuine fault, and must not be dressed up as a complaint about
					// the paste: that would send the payer to check a string that was
					// fine.
					.catch((e) => {
						if (id !== latest.current) return;
						setDecoded(null);
						setError(e.message);
					})
				.finally(() => {
					if (id === latest.current) setDecoding(false);
				});
		}, DECODE_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [api, walletId, payable, invoice, offer, lnurlInput, handover]);

	// A read LNURL: a pay link is paid from here; a withdraw or login link is
	// not a payment at all and gets a panel of its own in place of the table.
	const lnurlLink = decoded?.lnurl || null;
	const lnurlPanel = !!lnurlLink && lnurlLink.tag !== 'pay';

	// An invoice with no amount in it leaves the amount to the payer, so it has to
	// be asked for before anything can be estimated or paid.
	const needsAmount = decoded != null && !lnurlPanel && decoded.amountSats == null;
	const typedAmount = parseInt(amount, 10) || 0;
	const amountSats = needsAmount ? typedAmount : decoded?.amountSats ?? 0;
	// A pay link sets its own limits, in whole sats once the manager has read
	// them (it rounds the service's millisatoshis inward).
	const lnurlOutOfRange =
		lnurlLink?.tag === 'pay' && needsAmount && typedAmount > 0 &&
		(typedAmount < lnurlLink.minSats || typedAmount > lnurlLink.maxSats);

	// When the thing in the box stops being payable. An invoice counts its expiry
	// from its own timestamp; an offer names an absolute one outright, and most
	// offers name none at all, which is rather the point of a reusable code. Either
	// way a decoded thing without one has no expiry to show.
	//
	// The clock is ticked while one is on screen so that "expires in a minute"
	// becomes "expired" on its own rather than when something else happens to
	// re-render. Read before the estimate below, which must not be asked for at all
	// once the answer cannot be acted on.
	const expiresAt = !decoded
		? null
		: offer
		? decoded.absoluteExpiry != null
			? decoded.absoluteExpiry * 1000
			: null
		: decoded.timestamp != null && decoded.expiry != null
		? (decoded.timestamp + decoded.expiry) * 1000
		: null;
	useEffect(() => {
		if (expiresAt == null) return () => {};
		const timer = setInterval(() => setNow(Date.now()), 15000);
		setNow(Date.now());
		return () => clearInterval(timer);
	}, [expiresAt]);
	const expired = expiresAt != null && expiresAt <= now;

	useEffect(() => {
		// An expired invoice is not routable, so there is nothing to estimate. The
		// estimate is the most reassuring row in the panel, and offering one for a
		// payment this same card has just refused puts two statements on screen that
		// cannot both be acted on, which makes the refusal look arguable. It also
		// spends a daemon round trip on a payment that cannot happen.
		//
		// An offer gets no estimate either, and `invoice` being null for one is what
		// leaves it out. There is no route to price yet: an offer is not a
		// destination, it is a code that has to be exchanged for an invoice first,
		// and the blinded path that invoice comes back with is what a fee would be
		// worked out over.
		if (!invoice || !decoded || expired || amountSats <= 0) {
			// The sequence has to move even on the way out, or an estimate already in
			// flight still matches and writes its answer after the amount it was
			// asked about has gone. The decode effect above gets this right, which is
			// what made the omission here look accidental.
			latestEstimate.current += 1;
			setEstimate(null);
			setNoRoute(null);
			return () => {};
		}
		const id = ++latestEstimate.current;
		const timer = setTimeout(() => {
			api
				.post('/payment/estimate', needsAmount ? { bolt11: invoice, amountSats } : { bolt11: invoice })
				.then((e) => {
					if (id !== latestEstimate.current) return;
					setEstimate(e);
					setNoRoute(null);
				})
				// The daemon's NO_ROUTE is the one refusal that says nothing about
				// its cause, and the payer is left with an invoice that reads fine
				// and a button that fails. The cause is read from the wallet's own
				// figures below. Any other failure keeps the old silence: the row
				// is a courtesy, and a missing courtesy is not an error.
				.catch((e) => {
					if (id !== latestEstimate.current) return;
					setEstimate(null);
					if (e?.code === 'NO_ROUTE') explain(id, amountSats);
				});
		}, DECODE_DEBOUNCE_MS);
		return () => clearTimeout(timer);
		// explain reads the same decoded invoice and channel list this effect
		// closes over, so its identity adds nothing to the dependencies.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [api, invoice, decoded, expired, needsAmount, amountSats]);

	// A NO_ROUTE from the daemon covers four different situations (no channel,
	// a channel not taking payments yet, too little to send at all, a map that
	// reaches the recipient from none of the channels that could carry the
	// amount), and the facts it decided from are all readable from its own
	// API. They are asked for only once an estimate has failed, in parallel and
	// each on its own, so a route an older daemon lacks or a lookup that fails
	// never stands in the way of the note. A NOT_FOUND from /graph/node is an
	// answer (the map does not know the node) and is kept as null; any other
	// failure drops the key, so the reading claims nothing about that node.
	async function explain(seq, sats) {
		const lookups = noRouteLookups(decoded, channels);
		const [liquidity, peers, graphInfo, ...nodes] = await Promise.all([
			api.get('/liquidity').catch(() => null),
			api.get('/peers').catch(() => null),
			api.get('/graph/info').catch(() => null),
			...lookups.map((pk) =>
				api
					.get(`/graph/node?pubkey=${pk}`)
					.then((node) => [pk, node])
					.catch((e) => [pk, e?.code === 'NOT_FOUND' ? null : undefined])
			)
		]);
		if (seq !== latestEstimate.current) return;
		const graph = Object.fromEntries(nodes.filter(([, node]) => node !== undefined));
		setNoRoute(explainNoRoute({ amountSats: sats, decoded, channels, liquidity, peers, graph, graphInfo, lightningFirst: isLfbw }));
	}

	// The most that can leave over Lightning, for the amount slider a zero-amount
	// invoice needs: each usable channel's own send ceiling as the daemon
	// reports it, which is the local balance less the channel reserve (and the
	// commitment fee on a channel this wallet opened). The raw local balance
	// it used to sum put Max on a figure the channel refuses outright, as
	// "Insufficient balance for HTLC". A routing fee still comes out of it.
	const outbound = (channels || [])
		.filter(usable)
		.reduce((sum, c) => sum + channelSendableSats(c), 0);
	// The most the amount field offers: the channels' sendable figure, or a
	// pay link's own maximum when that is lower.
	const payCeiling = lnurlLink ? Math.min(outbound, lnurlLink.maxSats) : outbound;

	// The amount this payment asks for, from the request or the box. A
	// lightning-first wallet says what is arriving when it exceeds Can send
	// but not Total, and refuses outright above Total; the request stays in
	// the box either way, so a retry is a click and not a re-paste.
	const askedSats = decoded && !lnurlPanel ? decoded.amountSats || (needsAmount ? typedAmount : 0) : 0;
	const arriving = lfbwState ? arrivingFundsNote(askedSats, lfbwState) : null;
	const overTotal = lfbwState ? askedSats > 0 && askedSats > lfbwState.total : false;
	const overCanSend = lfbwState ? askedSats > 0 && askedSats > lfbwState.canSend : false;
	// Any other wallet is refused here too when the amount is above what its
	// channels can send, rather than left to a Pay button that can only fail.
	// Only once a usable channel has been read: with none, the no-route reading
	// says why, and while the list loads there is nothing to judge by.
	const overSendable =
		!lfbwState && askedSats > 0 && (channels || []).some(usable) && askedSats > outbound;
	// The commonest way to get there, and the most puzzling: a balance that has
	// not yet filled the channel reserve. Seen in the field on a 2,006,977 sat
	// channel the hub opened, whose 1% reserve (20,069 sats) was more than the
	// 20,000 the wallet held on it, so nothing at all could leave.
	const usableChannels = (channels || []).filter(usable);
	const heldSats = usableChannels.reduce((sum, c) => sum + (Number(c.localBalanceSats) || 0), 0);
	const reserveSats = usableChannels.reduce((sum, c) => sum + (Number(c.localReserveSats) || 0), 0);
	const fillingReserve =
		overSendable &&
		outbound === 0 &&
		usableChannels.length > 0 &&
		usableChannels.every(
			(c) =>
				c.localReserveWaived !== true &&
				Number(c.localReserveSats) > 0 &&
				(Number(c.localBalanceSats) || 0) <= Number(c.localReserveSats)
		);

	const pay = async () => {
		setBusy(true);
		setResult(null);
		try {
			// An offer is paid by its own route: the daemon fetches an invoice for it
			// over an onion message first, then pays that. The payer does not see the
			// intermediate invoice and has nothing to do with it, which is why this is
			// one button rather than a fetch step and a pay step.
			//
			// An LNURL is the same shape of thing, done by the manager instead: it
			// asks the service for an invoice for this amount and checks it is the
			// one described (amount, network, description hash) before handing it
			// over, and the invoice is then paid like any other.
			let fetched = null;
			if (lnurlLink) {
				fetched = await lnurlInvoice(walletId, lnurlLink, lnurlInput, needsAmount ? typedAmount : decoded.amountSats);
			}
			const body = fetched ? { bolt11: fetched.bolt11 } : offer ? { offer } : { bolt11: invoice };
			if (needsAmount && !fetched) body.amountSats = typedAmount;
			// The payment is held to the fee the panel just quoted, plus a little
			// headroom for rounding and a retry, the way the phone and web wallets
			// do. Without a cap of its own the daemon (beignet 0.23.0 and later)
			// applies a default of 1% with a 50 sat floor, which can refuse a route
			// the estimate row has already shown. An offer has no estimate, so it
			// pays under that default.
			if (!offer && estimate && !expired && Number.isInteger(estimate.estimatedFeeSats)) {
				body.maxFeeSats = estimate.estimatedFeeSats + LIGHTNING_FEE_HEADROOM_SATS;
			}
			const own = beginOwnPayment();
			let r;
			try {
				r = await api.post(offer && !fetched ? '/offer/pay' : '/invoice/pay-safe', body);
			} finally {
				endOwnPayment(own, r?.paymentHash);
			}
			setResult(r);
			if (fetched && r?.status === 'COMPLETED' && fetched.successAction) {
				setSuccess({ session: fetched.session || lnurlLink.session, action: fetched.successAction, preimage: r.preimage });
			}
			// The safe route answers a failure as a value, so a payment that found
			// no route after an estimate that did gets the same reading as a
			// failed estimate would have.
			if (r?.status === 'FAILED' && isNoRouteFailure(r.failureDescription) && !noRoute && !fetched) explain(latestEstimate.current, amountSats);
			toast(r.status === 'COMPLETED' ? 'Payment sent' : `Payment ${r.status}`, r.status === 'COMPLETED' ? 'success' : 'error');
			if (r.status === 'COMPLETED' && dest !== 'custom') setDest('custom');
			bump();
		} catch (e) {
			toast(e.message, 'error');
		} finally {
			setBusy(false);
		}
	};

	const clear = () => {
		onChange('');
		setAmount('');
		setResult(null);
		setDest('custom');
	};

	// The invoice names no amount, so the payer chooses it below exactly as for
	// any amountless invoice, and the estimate and the route reading apply as
	// they would to one pasted in.
	const onDest = async (val) => {
		setDest(val);
		setArrived(null);
		if (val === 'custom') {
			onChange('');
			return;
		}
		setFetchingInvoice(true);
		try {
			const r = await walletApi(val).post('/invoice/create', {
				description: rec?.name ? `From ${rec.name}` : 'Transfer between wallets'
			});
			onChange(r.bolt11);
		} catch (e) {
			toast(`Could not get an invoice: ${e.message}`, 'error');
			setDest('custom');
		} finally {
			setFetchingInvoice(false);
		}
	};

	return (
		<Card title="Pay a Lightning invoice or offer">
			{others.length > 0 && (
				<Field label="Send to">
					<select value={dest} onChange={(e) => onDest(e.target.value)}>
						<option value="custom">Invoice or offer</option>
						{others.map((w) => (
							<option key={w.id} value={w.id}>
								{w.name} ({w.network})
							</option>
						))}
					</select>
				</Field>
			)}
			<Field label="BOLT11 invoice or BOLT12 offer">
				<textarea
					ref={inputRef}
					rows={3}
					value={value}
					onChange={(e) => {
						onChange(e.target.value);
						setArrived(null);
						if (dest !== 'custom') setDest('custom');
					}}
					onFocus={() => setFocused(true)}
					onBlur={() => setFocused(false)}
					placeholder={fetchingInvoice ? 'Fetching invoice…' : 'lnbc… or lno…'}
				/>
			</Field>
			{arrived && (
				<div className="info-note" role="status">
					{arrived}
				</div>
			)}
			{parsed.kind === 'invalid' && mayRefuse && (
				<div className="error-note" role="alert">
					{parsed.message}
				</div>
			)}
			{parsed.kind === 'tap' && (
				<div className="error-note" role="alert" data-testid="send-tap-refusal">
					{TAP_NOT_PAYABLE_HERE}
				</div>
			)}
			{error && (
				<div className="error-note" role="alert">
					{error}
				</div>
			)}
			{/* Everything the daemon reads out of the invoice appears here without a
			    click, which left a screen reader nothing to hang the result on: the
			    table, the reading line and the refusals all arrived silently while
			    focus stayed in the textarea. Announced politely, so a reader is told
			    what they are about to pay rather than having to go looking. */}
			<div role="status" aria-live="polite">
				{/* Not `decoding && !decoded`: the panel is emptied the moment the
				    invoice changes, and the one moment the reader most needs to be told
				    "this is not your invoice yet" was exactly the moment that gate said
				    nothing. */}
				{decoding && (
					<div className="wallet-meta">Reading the {lnurlInput ? 'link' : offer ? 'offer' : 'invoice'}…</div>
				)}
				{parsed.kind === 'pubky' && pubkyRead.looking && (
					<div className="wallet-meta">Reading {pubkyRead.who}'s payment details…</div>
				)}
				{parsed.kind === 'pubky' && pubkyRead.error && (
					<div className="error-note" role="alert">
						{pubkyRead.error}
					</div>
				)}
				{decoded && !lnurlPanel && (
					<>
					<table style={{ marginTop: 4 }}>
						<tbody>
							<tr>
								<td className="wallet-meta">Amount</td>
								<td>{decoded.amountSats ? fmtSats(decoded.amountSats) : 'any (you choose below)'}</td>
							</tr>
							<tr>
								<td className="wallet-meta">Description</td>
								<td>{decoded.description || '-'}</td>
							</tr>
							{/* An offer names who is asking rather than who is being paid, and
							    it may say so in words as well as by node id. The words are the
							    issuer's own and unverified, so they are shown as the issuer's
							    claim rather than dressed up as an identity.
							    The "?" beside it is the whole of why this card behaves
							    differently for an offer: there is no fee estimate, and the
							    button takes longer to come back. Both follow from the exchange,
							    and neither is a fault. */}
							{lnurlLink ? (
							<tr>
								<td className="wallet-meta">Payee</td>
								<td>
									<LnurlFrom link={lnurlLink} />
								</td>
							</tr>
							) : (
							<tr>
								<td className="wallet-meta">
									{offer ? (
										<>
											Issuer
											<Help>
												An offer is a reusable code rather than a one-off request, so paying it asks
												the issuer for a fresh invoice first and then pays that. It takes a few
												seconds longer than paying an invoice, and the fee is not known until the
												invoice comes back.
											</Help>
										</>
									) : (
										'Payee'
									)}
								</td>
								{offer && decoded.issuer ? (
									<td>{decoded.issuer}</td>
								) : (
									<td className="mono">
										{shortId(offer ? decoded.issuerId : decoded.payeeNodeKey)}
									</td>
								)}
							</tr>
							)}
							{expiresAt != null && (
								<tr>
									<td className="wallet-meta">Expires</td>
									<td>
										{expired
											? `Expired ${fmtDuration((now - expiresAt) / 1000)} ago`
											: `In ${fmtDuration((expiresAt - now) / 1000)}`}
									</td>
								</tr>
							)}
							{/* The daemon can price a route its own channel then refuses
							    (one that cannot send at all is planned over its public
							    copy in the gossip graph), so the row is left out for an
							    amount this card already refuses. */}
							{estimate && !expired && !overSendable && (
								<tr>
									<td className="wallet-meta">Estimate</td>
									<td>
										~{fmtSats(estimate.estimatedFeeSats)} fee · {estimate.successProbabilityPct}% success ·{' '}
										{estimate.hopCount} hops
									</td>
								</tr>
							)}
						</tbody>
					</table>
					{decoded.warnings?.length > 0 && (
						<div className="info-note" style={{ marginTop: 12 }}>
							{decoded.warnings.map(formatInvoiceWarning).join(' ')}
						</div>
					)}
					{needsAmount && (
						<div style={{ marginTop: 12 }}>
							<AmountField
								label="Amount to pay (sats)"
								value={amount}
								onChange={setAmount}
								max={payCeiling}
								onMax={() => setAmount(String(payCeiling))}
								isMax={payCeiling > 0 && typedAmount === payCeiling}
								hint={
									// A pay link's own limits come first; the channels are
									// mentioned only when they, not the link, are what stops
									// the amount going higher.
									lnurlLink && outbound >= lnurlLink.maxSats
										? `${lnurlLink.domain} takes ${fmtSats(lnurlLink.minSats, 'sats')} to ${fmtSats(lnurlLink.maxSats, 'sats')}, so the amount is yours to choose within that.`
										: `${
												lnurlLink
													? `${lnurlLink.domain} takes ${fmtSats(lnurlLink.minSats, 'sats')} to ${fmtSats(lnurlLink.maxSats, 'sats')}. `
													: ''
										  }This ${
												lnurlLink ? 'payment' : offer ? 'offer' : 'invoice'
										  } names no amount, so it is yours to choose${
												outbound > 0
													? `, up to the ${fmtSats(
															outbound,
															'sats'
													  )} your channels can send right now. That is your Lightning balance less the channel reserve, and a routing fee comes out of it too.`
													: ', but your channels cannot send anything right now: what they hold has not yet filled the channel reserve.'
										  }`
								}
							/>
						</div>
					)}
					{expired && (
						<div className="error-note" role="alert">
							This {offer ? 'offer' : 'invoice'} has expired, so it can no longer be
							paid. Ask for a new one.
						</div>
					)}
					{lnurlOutOfRange && (
						<div className="error-note" role="alert" style={{ marginTop: 12 }}>
							{lnurlLink.domain} takes {fmtSats(lnurlLink.minSats, 'sats')} to {fmtSats(lnurlLink.maxSats, 'sats')}.
						</div>
					)}
					{!expired && arriving && (
						<div className="info-note" role="status" data-testid="arriving-funds" style={{ marginTop: 12 }}>
							{arriving}
						</div>
					)}
					{!expired && overTotal && (
						<div className="error-note" role="alert" data-testid="over-total" style={{ marginTop: 12 }}>
							This asks for {fmtSats(askedSats)}, more than this wallet holds in total ({fmtSats(lfbwState.total)}).
						</div>
					)}
					{!expired && overSendable && (
						<div className="error-note" role="alert" data-testid="over-sendable" style={{ marginTop: 12 }}>
							{fillingReserve ? (
								<>
									Nothing can be sent over Lightning yet. Your channel balance ({fmtSats(heldSats)}) is
									still below the channel reserve ({fmtSats(reserveSats)}), the part of the channel your
									peer requires you to keep, so a payment can leave only from what you hold above it.
									Receiving more over Lightning fills the reserve.
								</>
							) : (
								<>
									This wallet can send up to {fmtSats(outbound)} over Lightning right now, which does
									not cover {fmtSats(askedSats)}. The rest of your channel balance stays behind as the
									channel reserve (and, on a channel you opened, its commitment fee), so it cannot
									leave in a payment.
								</>
							)}
						</div>
					)}
					{/* A lightning-first wallet's own notes above carry better figures
					    for a shortfall (what is arriving, and when), so they win, and so
					    does the plainer over-sendable note just above. */}
					{!expired && !arriving && !overTotal && !overSendable && noRoute && (
						<div className="error-note" role="alert" data-testid="no-route" style={{ marginTop: 12 }}>
							{noRoute.message}
							{noRoute.remedy && <Help>{noRoute.remedy}</Help>}
						</div>
					)}
					</>
				)}
			</div>
			{/* A withdraw or login link is not a payment: its panel stands in for
			    the table and the Pay button, outside the live region so its
			    fields are not read out on every change. Clear goes beside the
			    panel's own button rather than on a row of its own. */}
			{lnurlLink?.tag === 'withdraw' && (
				<LnurlWithdraw
					key={lnurlLink.session}
					id={walletId}
					api={api}
					rec={rec}
					link={lnurlLink}
					lastReceive={lastReceive}
					onDone={bump}
					actions={<Button onClick={clear}>Clear</Button>}
				/>
			)}
			{lnurlLink?.tag === 'login' && (
				<LnurlAuth key={lnurlLink.session} id={walletId} link={lnurlLink} actions={<Button onClick={clear}>Clear</Button>} />
			)}
			{!lnurlPanel && (
			<div className="center-actions">
				<Button
					variant="primary"
					busy={busy}
					onClick={pay}
					disabled={
						!decoded ||
						decoding ||
						fetchingInvoice ||
						expired ||
						(needsAmount && typedAmount <= 0) ||
						lnurlOutOfRange ||
						overTotal ||
						overCanSend ||
						overSendable ||
						(noRoute != null && BLOCKS_PAY.has(noRoute.code))
					}
				>
					{decoded?.amountSats ? `Pay ${fmtSats(decoded.amountSats)}` : 'Pay'}
				</Button>
				{value && <Button onClick={clear}>Clear</Button>}
			</div>
			)}
			{result && (
				<div
					className={result.status === 'COMPLETED' ? 'info-note' : 'error-note'}
					role={result.status === 'COMPLETED' ? 'status' : 'alert'}
					style={{ marginTop: 12 }}
				>
					Payment {result.status}
					{result.feeSats != null ? ` · fee ${fmtSats(result.feeSats)}` : ''}
					{result.failureDescription ? ` · ${result.failureDescription}` : ''}
				</div>
			)}
			{success && <LnurlSuccess id={walletId} session={success.session} action={success.action} preimage={success.preimage} />}
		</Card>
	);
}

/**
 * A read LNURL in the shape the card's decode state takes: a pay link reads
 * like an invoice (a fixed amount when its limits allow only one), and the
 * link itself rides along for the panel and the pay step.
 */
function lnurlDecoded(link) {
	if (link.tag !== 'pay') return { lnurl: link };
	return {
		lnurl: link,
		amountSats: link.minSats === link.maxSats ? link.minSats : null,
		description: link.description
	};
}

function Keysend({ api, channels, bump }) {
	const toast = useToast();
	const [pubkey, setPubkey] = useState('');
	const [amount, setAmount] = useState('');
	const [busy, setBusy] = useState(false);

	// The most that can leave over Lightning: each usable channel's send
	// ceiling as the daemon reports it, the local balance less the channel
	// reserve (and the commitment fee on a channel this wallet opened). Routing
	// fees still come out of it, so the very top may not go through.
	const outbound = (channels || [])
		.filter(usable)
		.reduce((sum, c) => sum + channelSendableSats(c), 0);

	const send = async () => {
		setBusy(true);
		try {
			const own = beginOwnPayment();
			let r;
			try {
				r = await api.post('/keysend/safe', {
					pubkey: pubkey.trim(),
					amountSats: parseInt(amount, 10)
				});
			} finally {
				endOwnPayment(own, r?.paymentHash);
			}
			toast(r.status === 'COMPLETED' ? 'Keysend sent' : `Keysend ${r.status}`, r.status === 'COMPLETED' ? 'success' : 'error');
			bump();
		} catch (e) {
			toast(e.message, 'error');
		} finally {
			setBusy(false);
		}
	};

	return (
		<Card title="Keysend (spontaneous payment)">
			<Field label="Destination node pubkey">
				<input value={pubkey} onChange={(e) => setPubkey(e.target.value)} placeholder="02…" />
			</Field>
			<AmountField
				label="Amount (sats)"
				value={amount}
				onChange={setAmount}
				max={outbound}
				onMax={() => setAmount(String(outbound))}
				isMax={outbound > 0 && parseInt(amount, 10) === outbound}
				hint="Bounded by what your channels can send right now: your Lightning balance less the channel reserve. Routing fees come out of it too, so the very top of the range may not go through."
			/>
			<Button variant="primary" busy={busy} onClick={send} disabled={!pubkey || !amount}>
				Send keysend
			</Button>
		</Card>
	);
}
