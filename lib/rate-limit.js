// Per-client token buckets for the public HTTP routes. Bounded: once `maxKeys`
// clients are tracked, the least recently seen are forgotten.

export class RateLimiter {
	/**
	 * @param {{ rate: number, burst: number, maxKeys?: number, now?: () => number }} o
	 *   rate: tokens refilled per second; burst: bucket size.
	 */
	constructor({ rate, burst, maxKeys = 50_000, now = () => Date.now() }) {
		this.rate = rate;
		this.burst = burst;
		this.maxKeys = maxKeys;
		this.now = now;
		this.buckets = new Map();
	}

	/** @returns {{ ok: boolean, retryAfter: number }} retryAfter in whole seconds */
	take(key, cost = 1) {
		const t = this.now();
		let b = this.buckets.get(key);
		if (b) {
			b.tokens = Math.min(this.burst, b.tokens + ((t - b.at) / 1000) * this.rate);
			b.at = t;
			this.buckets.delete(key); // re-insert: Map order = least recently seen first
		} else {
			b = { tokens: this.burst, at: t };
		}
		this.buckets.set(key, b);
		while (this.buckets.size > this.maxKeys) this.buckets.delete(this.buckets.keys().next().value);
		if (b.tokens >= cost) {
			b.tokens -= cost;
			return { ok: true, retryAfter: 0 };
		}
		return { ok: false, retryAfter: Math.max(1, Math.ceil((cost - b.tokens) / this.rate)) };
	}
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * The client's IP. Proxy headers are only believed when `trustProxy` is set
 * (behind the Cloudflare tunnel, which overwrites cf-connecting-ip); otherwise any
 * client could pick its own rate-limit bucket.
 */
export function clientIp(req, trustProxy) {
	const socket = req.socket?.remoteAddress || '';
	if (trustProxy) {
		const cf = req.headers['cf-connecting-ip'];
		if (typeof cf === 'string' && cf) return cf.trim();
		const xff = req.headers['x-forwarded-for'];
		if (typeof xff === 'string' && xff) return xff.split(',')[0].trim();
	}
	return socket;
}

/** The agents call this server over loopback; those requests are never limited. */
export function isInternal(req, trustProxy) {
	const socket = req.socket?.remoteAddress || '';
	if (!LOOPBACK.has(socket)) return false;
	// Behind a tunnel every request arrives over loopback; external ones carry a proxy header.
	return !(trustProxy && (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']));
}
