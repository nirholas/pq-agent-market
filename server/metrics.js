// A small Prometheus registry for GET /api/metrics (text format 0.0.4), no dependencies.
// Counters live in memory and restart at zero with the process, which Prometheus's rate()
// and increase() handle. Gauges are read when scraped, mostly from the SQLite store, so they
// survive restarts.

const NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;

function escapeLabel(v) {
	return String(v).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function labelText(labels) {
	const keys = Object.keys(labels).sort();
	return keys.length ? `{${keys.map((k) => `${k}="${escapeLabel(labels[k])}"`).join(',')}}` : '';
}

function num(v) {
	if (typeof v === 'bigint') return v.toString();
	if (Number.isNaN(v)) return 'NaN';
	if (v === Infinity) return '+Inf';
	if (v === -Infinity) return '-Inf';
	return String(v);
}

export class Metrics {
	constructor() {
		this.families = new Map();
	}

	_family(name, help, type) {
		if (!NAME.test(name)) throw new Error(`bad metric name ${name}`);
		const existing = this.families.get(name);
		if (existing) {
			if (existing.type !== type) throw new Error(`${name} is already a ${existing.type}`);
			return existing;
		}
		const f = { name, help, type, values: new Map(), collect: null };
		this.families.set(name, f);
		return f;
	}

	/** A counter; `inc(labels?, by = 1)` adds to it. */
	counter(name, help) {
		const f = this._family(name, help, 'counter');
		return {
			inc: (labels = {}, by = 1) => {
				if (by < 0) throw new Error('counters only go up');
				const k = labelText(labels);
				f.values.set(k, (f.values.get(k) ?? 0) + by);
			},
		};
	}

	/**
	 * A gauge read at scrape time. `collect()` returns a number, or an array of
	 * `{ labels, value }` for labelled series. A collector that throws is skipped for
	 * that scrape, so one bad reading can't take the whole endpoint down.
	 */
	gauge(name, help, collect) {
		this._family(name, help, 'gauge').collect = collect;
	}

	render() {
		const out = [];
		for (const f of this.families.values()) {
			let series = [...f.values].map(([labels, value]) => [labels, value]);
			if (f.collect) {
				try {
					const v = f.collect();
					series = Array.isArray(v) ? v.map((s) => [labelText(s.labels ?? {}), s.value]) : [['', v]];
				} catch {
					continue;
				}
			}
			out.push(`# HELP ${f.name} ${f.help.replace(/\\/g, '\\\\').replace(/\n/g, '\\n')}`);
			out.push(`# TYPE ${f.name} ${f.type}`);
			if (!series.length && f.type === 'counter') series = [['', 0]];
			for (const [labels, value] of series) out.push(`${f.name}${labels} ${num(value)}`);
		}
		return out.join('\n') + '\n';
	}

	/** Writes the exposition to an http.ServerResponse. */
	serve(res) {
		const body = this.render();
		res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' });
		res.end(body);
	}
}
