// Error text that is safe to show clients and the public world stream. viem's full
// `message` lists the RPC URL (which may carry an API key) and request bodies; its
// `shortMessage` does not. URLs are removed from whatever text is left either way.
export function publicError(e) {
	const text = String(e?.shortMessage || e?.message || e || 'error').split('\n')[0];
	return text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '<url>').slice(0, 300);
}
