import { useState } from 'react';
import { Button } from './ui.jsx';

export function useTableSort(columns, initialKey) {
	const defaultSort = (key) => ({ key, direction: columns.find(([id]) => id === key)[2] });
	const [sort, setSort] = useState(() => defaultSort(initialKey));
	const selectSort = (key) => setSort((prev) => {
		if (prev.key !== key) return defaultSort(key);
		return { key, direction: prev.direction === 'ascending' ? 'descending' : 'ascending' };
	});
	return [sort, selectSort];
}

export function MobileTableSort({ columns, sort, onSort }) {
	const ascending = sort.direction === 'ascending';
	return (
		<div className="mobile-table-sort">
			<label>Sort by
				<select value={sort.key} onChange={(e) => onSort(e.target.value)}>
					{columns.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
				</select>
			</label>
			<Button className="sm" onClick={() => onSort(sort.key)}>
				{ascending ? 'Ascending ' : 'Descending '}<span aria-hidden="true">{ascending ? '↑' : '↓'}</span>
			</Button>
		</div>
	);
}

export function SortableHeaders({ columns, sort, onSort }) {
	return columns.map(([key, label]) => {
		const active = sort.key === key;
		return (
			<th key={key} scope="col" aria-sort={active ? sort.direction : undefined}>
				<button type="button" className="table-sort" onClick={() => onSort(key)}>
					{label}<span aria-hidden="true">{active ? (sort.direction === 'ascending' ? '↑' : '↓') : '↕'}</span>
				</button>
			</th>
		);
	});
}
