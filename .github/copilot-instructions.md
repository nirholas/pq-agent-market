# Copilot instructions

The source of truth for working in this repository is [AGENTS.md](../AGENTS.md). Read it first.
The rules that matter most:

- Never commit keys, seeds or `.env` files.
- Never broadcast to BNB Smart Chain mainnet unless the user asked for that exact step.
- Don't change compiler settings, salts or contract bytecode: they pin the deterministic addresses.
- The ML-DSA-44 Solidity verifier is unaudited. Never describe it as audited.
