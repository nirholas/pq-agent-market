import test from 'node:test';
import assert from 'node:assert/strict';
import { addUsd, toWei, usd } from './chain.js';

test('addUsd keeps running USD totals exact (no float drift in the public ledger)', () => {
	let total = 0;
	for (let i = 0; i < 9; i++) total = addUsd(total, usd(toWei(0.0005)));
	assert.equal(total, 0.0045);
	let naive = 0;
	for (let i = 0; i < 9; i++) naive += 0.0005;
	assert.notEqual(naive, 0.0045); // what the ledger used to report
	assert.equal(addUsd(0.1, 0.2), 0.3);
});
