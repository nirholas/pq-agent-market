import test from 'node:test';
import assert from 'node:assert/strict';
import { Metrics } from './metrics.js';

test('renders counters and gauges in Prometheus text format', () => {
	const m = new Metrics();
	const hits = m.counter('demo_hits_total', 'Hits');
	hits.inc({ kind: 'api' });
	hits.inc({ kind: 'api' }, 2);
	hits.inc({ kind: 'x402' });
	m.gauge('demo_size', 'Size', () => 7);
	m.gauge('demo_by_state', 'By state', () => [{ labels: { state: 'ready' }, value: 2 }, { labels: { state: 'total' }, value: 5 }]);
	m.gauge('demo_big', 'A bigint', () => 10n ** 20n);
	assert.equal(
		m.render(),
		[
			'# HELP demo_hits_total Hits',
			'# TYPE demo_hits_total counter',
			'demo_hits_total{kind="api"} 3',
			'demo_hits_total{kind="x402"} 1',
			'# HELP demo_size Size',
			'# TYPE demo_size gauge',
			'demo_size 7',
			'# HELP demo_by_state By state',
			'# TYPE demo_by_state gauge',
			'demo_by_state{state="ready"} 2',
			'demo_by_state{state="total"} 5',
			'# HELP demo_big A bigint',
			'# TYPE demo_big gauge',
			'demo_big 100000000000000000000',
			'',
		].join('\n'),
	);
});

test('an untouched counter reads 0, label values are escaped, and a failing gauge is skipped', () => {
	const m = new Metrics();
	m.counter('demo_none_total', 'Never incremented');
	m.counter('demo_odd_total', 'Odd labels').inc({ path: 'a"b\\c\nd' });
	m.gauge('demo_broken', 'Throws', () => {
		throw new Error('db locked');
	});
	const text = m.render();
	assert.match(text, /^demo_none_total 0$/m);
	assert.ok(text.includes('demo_odd_total{path="a\\"b\\\\c\\nd"} 1'));
	assert.ok(!text.includes('demo_broken'));
});

test('rejects bad names, negative increments and type clashes', () => {
	const m = new Metrics();
	assert.throws(() => m.counter('bad-name', 'x'));
	assert.throws(() => m.counter('ok_total', 'x').inc({}, -1));
	m.gauge('ok_gauge', 'x', () => 1);
	assert.throws(() => m.counter('ok_gauge', 'x'));
});

test('serve() sends the exposition with the Prometheus content type', () => {
	const m = new Metrics();
	m.gauge('demo_up', 'Up', () => 1);
	let head;
	let body;
	m.serve({ writeHead: (status, headers) => (head = { status, headers }), end: (b) => (body = b) });
	assert.equal(head.status, 200);
	assert.equal(head.headers['content-type'], 'text/plain; version=0.0.4; charset=utf-8');
	assert.match(body, /^demo_up 1$/m);
});
