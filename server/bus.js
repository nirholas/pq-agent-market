// Fan-out of world events to Server-Sent Events viewers (docs/PROTOCOL.md).
const MAX_BUFFERED = 1 << 20;
const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));

export class Bus {
	constructor({ history = 60, maxClients = 1000 } = {}) {
		this.maxClients = maxClients;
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
			if (res.writableEnded) continue;
			// A viewer that stops reading would make the server buffer every event for it.
			if (res.writableLength > MAX_BUFFERED) {
				this.clients.delete(res);
				res.destroy();
				continue;
			}
			res.write(chunk);
		}
	}

	attach(req, res, snapshot) {
		if (this.clients.size >= this.maxClients) {
			res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '30' });
			return res.end('{"error":"too many viewers, retry shortly"}');
		}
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
