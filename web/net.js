// The live connection: one EventSource on /api/world/stream, reconnecting with
// backoff. Hands parsed events to the handlers; never fabricates anything.

export function connectLive(handlers) {
	let es = null;
	let retry = 1000;
	let closed = false;

	const open = () => {
		if (closed) return;
		handlers.status?.('connecting');
		es = new EventSource('/api/world/stream');
		es.addEventListener('open', () => {
			retry = 1000;
			handlers.status?.('live');
		});
		for (const type of ['snapshot', 'tick', 'market']) {
			es.addEventListener(type, (ev) => {
				let data;
				try {
					data = JSON.parse(ev.data);
				} catch {
					return;
				}
				handlers[type]?.(data);
			});
		}
		es.addEventListener('error', () => {
			handlers.status?.('reconnecting');
			es.close();
			setTimeout(open, retry);
			retry = Math.min(retry * 2, 15000);
		});
	};
	open();

	return {
		close() {
			closed = true;
			es?.close();
		},
		async ledger(limit = 50) {
			const r = await fetch(`/api/world/ledger?limit=${limit}`);
			if (!r.ok) throw new Error(`ledger HTTP ${r.status}`);
			return r.json();
		},
	};
}
