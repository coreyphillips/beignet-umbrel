import { fmtSats } from './format.js';

export const ACTIVITY_PAGE_SIZE = 50;

export const ACTIVITY_COLUMNS = [
	['rail', 'Rail', 'ascending'],
	['type', 'Direction', 'ascending'],
	['when', 'When', 'descending'],
	['status', 'Status', 'ascending'],
	['id', 'ID', 'ascending'],
	['fee', 'Fee', 'descending'],
	['amount', 'Amount', 'descending']
];

/** An amount with the way it went in front of it: what came in is a plus. */
export function signedSats(amount, type) {
	if (amount == null) return '-';
	const figure = fmtSats(amount);
	return Number(amount) === 0 ? figure : `${type === 'received' ? '+' : '\u2212'}${figure}`;
}

const textOrder = new Intl.Collator(undefined, { sensitivity: 'base' });

function numberOrNull(value) {
	if (value == null || value === '') return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}

function compare(left, right, direction) {
	if (left == null || right == null) return Number(left == null) - Number(right == null);
	const order = typeof left === 'number' ? left - right : textOrder.compare(left, right);
	return direction === 'ascending' ? order : -order;
}

export function activityRows(data, tab, sort) {
	if (!data || tab === 'utxos') return [];
	const rows = [];
	if (tab !== 'lightning') {
		for (const item of data.txs || []) {
			const amount = numberOrNull(item.valueSats);
			rows.push({
				kind: 'tx',
				item,
				key: `tx:${item.txid}`,
				rail: 'On-chain',
				id: item.txid,
				type: item.type,
				amount: amount == null ? null : Math.abs(amount),
				fee: numberOrNull(item.feeSats),
				status: item.confirmed ? 'confirmed' : item.dropped ? 'dropped' : 'pending',
				when: numberOrNull(item.confirmTimestamp || item.timestamp || null)
			});
		}
	}
	if (tab !== 'onchain') {
		const payments = data.payments || [];
		const visible = tab === 'lightning' ? payments.slice(0, ACTIVITY_PAGE_SIZE) : payments;
		for (const item of visible) {
			rows.push({
				kind: 'payment',
				item,
				key: `payment:${item.paymentHash}:${item.createdAt}`,
				rail: 'Lightning',
				id: item.paymentHash,
				type: item.direction === 'INCOMING' ? 'received' : 'sent',
				amount: numberOrNull(item.amountSats),
				fee: numberOrNull(item.feeSats),
				status: item.status,
				when: numberOrNull(item.completedAt || item.createdAt || null)
			});
		}
	}
	if (tab === 'all') {
		rows.sort((a, b) =>
			compare(a[sort.key], b[sort.key], sort.direction)
			|| compare(a.when, b.when, 'descending')
			|| textOrder.compare(a.key, b.key)
		);
	}
	return rows;
}
