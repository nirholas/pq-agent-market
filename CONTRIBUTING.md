# Contributing

Issues and pull requests are welcome.

1. Read [AGENTS.md](AGENTS.md) for the layout, commands and the rules that keep funds and
   deterministic addresses safe. They apply to human contributors too.
2. Run `npm test` and `(cd contracts && forge test -vv)` before you open a PR.
3. Keep PRs focused. If you change the protocol, update [docs/X402-PQ-CHANNEL.md](docs/X402-PQ-CHANNEL.md)
   or [docs/PROTOCOL.md](docs/PROTOCOL.md) in the same PR.
4. Security issues go through [SECURITY.md](SECURITY.md), not public issues.

Good first contributions: an x402 client for another language that pays with `pq-channel`
vouchers, a new data stall, or a viewer for the world stream.
