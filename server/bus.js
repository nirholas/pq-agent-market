// Fan-out of world events to Server-Sent Events viewers (docs/PROTOCOL.md).
const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));

export class Bus {
	constructor({ history = 60 } = {}) {
		this.clients = new Set();
		this.recent = [];
		this.history = history;
		this.listeners = new Set();
		setInterval(() => this._write(': keepalive\n\n'), 20_000).unref();
	}

	market(ev) {
		const e = { t: Date.now(), ...ev };
		this.recent.push(e);
		if (this.recent.length > this.history) this.recent.shift();
		this.send('market', e);
		for (const fn of this.listeners) fn(e);
		return e;
	}

	onMarket(fn) {
		this.listeners.add(fn);
	}

	send(type, data) {
		this._write(`event: ${type}\ndata: ${json(data)}\n\n`);
	}

	_write(chunk) {
		for (const res of this.clients) {
			if (!res.writableEnded) res.write(chunk);
		}
	}

	attach(req, res, snapshot) {
		res.writeHead(200, {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-cache, no-transform',
			connection: 'keep-alive',
			'x-accel-buffering': 'no',
		});
		res.write(`retry: 3000\nevent: snapshot\ndata: ${json(snapshot)}\n\n`);
		for (const e of this.recent) res.write(`event: market\ndata: ${json(e)}\n\n`);
		this.clients.add(res);
		req.on('close', () => this.clients.delete(res));
	}
}
