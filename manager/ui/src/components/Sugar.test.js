import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement as h, useState } from 'react';
import { render } from '../../test/render.mjs';
import Sugar from './Sugar.jsx';

test('sugar falls for a receive that lands while the page is open, not for one before it', async () => {
	let land;
	function Page() {
		const [burst, setBurst] = useState(1);
		land = setBurst;
		return h(Sugar, { burst });
	}
	const view = await render(Page, {});
	assert.equal(view.$('.sugar'), null, 'nothing for what had already arrived');
	await act(async () => land(2));
	assert.ok(view.$('.sugar'));
	assert.equal(view.$('.sugar').getAttribute('aria-hidden'), 'true');
	await view.unmount();
});
