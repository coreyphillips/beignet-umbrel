import { useEffect, useState } from 'react';
import { useToast } from '../../../../components/Toast.jsx';
import { Button, Card, Empty, Skeleton } from '../../../../components/ui.jsx';
import { useAssetsApi } from '../../../../hooks/useAssets.js';
import { usePoll } from '../../../../hooks/usePoll.js';
import { lightningRefusal } from '../../../../lib/asset-lightning.js';
import { channelWarnings, lightningHeld, submitOnce } from '../../../../lib/assets.js';
import { idempotencyKey } from '../../../../lib/assets-api.js';
import { fmtSats } from '../../../../lib/format.js';
import { useFees } from '../shared.jsx';
import AssetChannelRows, { CloseAssetChannelModal, ReclaimFundingModal } from './AssetChannelRows.jsx';
import OpenAssetChannelModal from './OpenAssetChannelModal.jsx';

const clickOrigin = (e) => (e && typeof e.clientX === 'number' ? { x: e.clientX, y: e.clientY } : null);

/**
 * The asset channels of a wallet, on its Channels tab: the list, opening
 * one, closing one, and taking back the funding of an open that will not
 * confirm.
 *
 * Mounted only for a wallet that is offered asset channels
 * (assetChannelsOffered in lib/asset-lightning.js), so a wallet that is not
 * never asks for the list and never sees the card.
 *
 * An asset's own page sends its "Open channel" button here with the asset
 * in hand (`route.state.openAsset`), and the dialog opens on that asset.
 *
 * `status` is the assets host's status. What it says is wrong with a
 * channel (one the node no longer holds, a close whose assets are not back)
 * is said above the list, in the host's own sentences. A node that does not
 * offer asset channels is said above the card: nothing new is opened, and
 * the channels there already are stay listed and can be closed.
 */
export default function AssetChannelsCard({ id, api, tick, bump, route, go, status }) {
	const toast = useToast();
	const assets = useAssetsApi(api);
	const fees = useFees(api);
	const [modal, setModal] = useState(null);
	const { data, error, refresh } = usePoll(() => assets.channels(), 8000, [assets, tick]);
	const channels = data?.channels || null;

	const held = lightningHeld(status);
	const wanted = route?.state?.openAsset || null;
	useEffect(() => {
		if (!wanted) return;
		if (!held) setModal({ type: 'open', assetKey: wanted, origin: null });
		// The request is spent. Without this, coming back to the tab, or
		// reloading it, would open the dialog again.
		if (go) go('channels', { replace: true });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [wanted]);

	const changed = () => {
		refresh();
		if (bump) bump();
	};

	const close = async (channel, force, loseUnits) => {
		try {
			await assets.closeChannel({ channelId: channel.channelId, force, loseUnits });
		} catch (e) {
			throw lightningRefusal(e, { asset: channel.asset });
		}
		toast(
			loseUnits
				? `Force closing the ${channel.asset?.name} channel. The units in it are lost.`
				: force
					? `Force closing the ${channel.asset?.name} channel. The funds come back after its safety delay.`
					: `Closing the ${channel.asset?.name} channel. ${channel.oldFormat === 'lost' ? 'Its bitcoin comes' : 'The funds come'} back on-chain once it confirms.`,
			'success'
		);
		setModal(null);
		changed();
	};

	// Asked for once: the key goes with the request, so a second press, or an
	// answer that was lost on the way, never takes the same funding back twice.
	const reclaim = async (channel, feeRate) => {
		let answer;
		try {
			answer = await submitOnce((k) => assets.reclaimChannel({ channelId: channel.channelId, feeRate }, k), idempotencyKey());
		} catch (e) {
			throw lightningRefusal(e, { asset: channel.asset });
		}
		const cost = answer && answer.feeSats !== null && answer.feeSats !== undefined ? ` The miner fee is ${fmtSats(answer.feeSats)}.` : '';
		toast(`Taking the funding of the ${channel.asset?.name} channel back.${cost} It is done once that transaction confirms.`, 'success');
		setModal(null);
		changed();
	};

	return (
		<>
			{held && (
				<div className="error-note" role="alert" data-testid="asset-channels-held" data-code={held.code}>
					{held.text}
				</div>
			)}
			<Card
				title="Asset channels"
				help="A Lightning channel funded with an asset. Payments through it are made in the asset, and the peer exchanges it for bitcoin at a price it quotes each time."
				actions={
					<Button
						variant="primary"
						className="sm"
						data-testid="asset-channel-open"
						disabled={!!held}
						title={held ? held.text : undefined}
						onClick={(e) => setModal({ type: 'open', assetKey: null, origin: clickOrigin(e) })}
					>
						Open asset channel
					</Button>
				}
			>
				{channelWarnings(status).map((w) => (
					<div
						key={w.code}
						className={w.tone === 'info' ? 'info-note' : 'error-note'}
						role={w.tone === 'info' ? 'status' : 'alert'}
						data-testid="asset-channels-warning"
						data-code={w.code}
					>
						{w.text}
					</div>
				))}
				<div data-testid="asset-channels" data-count={channels ? channels.length : ''}>
					{!channels && error ? (
						<div className="error-note" role="alert">
							{lightningRefusal(error).text}
						</div>
					) : !channels ? (
						<Skeleton height={72} />
					) : channels.length === 0 ? (
						<Empty>No asset channels. Open one to send and receive an asset over Lightning.</Empty>
					) : (
						<AssetChannelRows
							channels={channels}
							network={status?.network}
							onClose={(c, e) => setModal({ type: 'close', channel: c, origin: clickOrigin(e) })}
							onReclaim={(c, e) => setModal({ type: 'reclaim', channel: c, origin: clickOrigin(e) })}
						/>
					)}
				</div>
			</Card>

			{modal?.type === 'open' && (
				<OpenAssetChannelModal
					id={id}
					api={api}
					assetKey={modal.assetKey}
					feeCoins={status?.lightning?.feeCoins || null}
					origin={modal.origin}
					onClose={() => setModal(null)}
					onDone={() => {
						setModal(null);
						changed();
					}}
				/>
			)}
			{modal?.type === 'close' && (
				<CloseAssetChannelModal
					channel={modal.channel}
					origin={modal.origin}
					onClose={() => setModal(null)}
					onConfirm={(force, loseUnits) => close(modal.channel, force, loseUnits)}
				/>
			)}
			{modal?.type === 'reclaim' && (
				<ReclaimFundingModal
					channel={modal.channel}
					fees={fees}
					origin={modal.origin}
					onClose={() => setModal(null)}
					onConfirm={(feeRate) => reclaim(modal.channel, feeRate)}
				/>
			)}
		</>
	);
}
