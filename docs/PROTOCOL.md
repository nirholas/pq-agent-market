# World stream protocol

The market server runs the agents. Browsers only watch. Everything a viewer sees comes
from one Server-Sent Events stream, plus two JSON endpoints for the first paint.

## Endpoints

| Method | Path | Returns |
|---|---|---|
| GET | `/api/world/state` | a `snapshot` object (below) |
| GET | `/api/world/stream` | `text/event-stream`; the first event is always `snapshot` |
| GET | `/api/world/ledger?limit=50` | `{ settlements: Settlement[], totals }` newest first |
| GET | `/api/metrics` | Prometheus text format 0.0.4 (operator monitoring; see `deploy/README.md`) |
| GET | `/` | the 3D client (`web/`) |
| GET | `/shared/*` | `shared/` (the layout in `shared/world.js`) |
| GET | `/vendor/three/*` | `node_modules/three/*` |

## SSE events

Every event has `event:` set to its type and a JSON `data:` line.

### `snapshot`

```json
{
  "t": 1765600000000,
  "chain": { "id": 56, "name": "BNB Smart Chain", "explorer": "https://bscscan.com", "mode": "mainnet" },
  "contracts": { "entryPoint": "0x…", "verifier": "0x…", "factory": "0x…", "channel": "0x…", "usdc": "0x…" },
  "stalls": [ { "id": "yields", "name": "Yield Desk", "priceUsd": 0.001, "payTo": "0x…", "side": -1, "z": -30, "color": "#3fb6a8", "blurb": "…" } ],
  "shops":  [ { "id": "shop-ada", "agentId": "ada", "name": "Ada's Digest", "priceUsd": 0.0015, "side": 1, "z": -22, "product": "…" } ],
  "agents": [ AgentState ]
}
```

`mode` is `mainnet`, `fork` (an anvil fork of BSC mainnet) or `dry` (no chain; payments are
signed and verified but never settled). The client must show the mode visibly when it is not
`mainnet`.

`AgentState`:

```json
{
  "id": "ada", "name": "Ada", "color": "#f2a65a",
  "avatarUrl": "https://three.ws/avatars/default.glb",
  "address": "0x…",            // the agent's PQ smart account
  "erc8004Id": "123" | null,    // ERC-8004 identity token, once registered
  "pos": [x, z], "heading": radians, "state": "idle|walking|queueing|paying|reading|restocking|selling",
  "target": "yields" | "shop-bo" | null,
  "speech": "short line or null",
  "usdc": "0.0421", "bnb": "0.0019",   // decimal strings, display only
  "spentUsd": 0.013, "earnedUsd": 0.006, "purchases": 9, "sales": 4
}
```

### `tick` (about 5 per second)

```json
{ "t": 1765600000200, "agents": [ { "id": "ada", "pos": [x, z], "heading": 1.2, "state": "walking", "speech": null } ] }
```

The client interpolates between ticks. The server walks agents at 1.3–1.6 m/s.
`heading` is `atan2(dx, dz)` in radians: 0 faces +z, π/2 faces +x.
Every tenth tick (every 2 s) each entry is a full `AgentState` (balances and stats included);
clients merge whatever fields are present.

### `market` (one event per step of a purchase)

```json
{ "t": …, "type": "…", "agentId": "ada", … }
```

| `type` | Extra fields | Meaning |
|---|---|---|
| `request` | `target`, `url` | the agent called a paid endpoint |
| `challenge` | `target`, `priceUsd`, `payTo`, `scheme` | the server answered `402 Payment Required` |
| `voucher` | `target`, `payTo`, `amountUsd`, `cumulativeUsd`, `sigBytes` | the agent signed an ML-DSA-44 voucher (2,420 bytes) |
| `paid` | `target`, `amountUsd`, `latencyMs` | the voucher verified and the data was served (HTTP 200) |
| `data` | `target`, `summary` | one line describing what the agent learned |
| `sale` | `sellerId`, `buyerId`, `buyer`, `amountUsd` | an agent's shop made a sale (no `agentId`; `sellerId` is the shop owner) |
| `settle` | `payer`, `payee`, `amountUsd`, `txHash`, `url`, `gasUsed` | vouchers were redeemed on-chain (a real BSC transaction) |
| `userop` | `kind` (`deploy`, `deposit`, `register`), `userOpHash`, `txHash`, `url`, `gasUsed` | the agent's PQ wallet ran an ERC-4337 UserOperation |
| `error` | `message` | something failed; shown, never hidden |

`Settlement` in `/api/world/ledger` has `kind` (`redeem`, `deploy`, `deposit`), `payer`, `payee`,
`payerName`, `payeeName`, `agentId`, `amountUsd`, `txHash`, `url`, `gasUsed`, `at`.
`totals` is `{ settledUsd, settlements, gasSpentTodayBnb, stallSales, stallRevenueUsd }`.
Shops carry `color` (the owning agent's). Agents queueing at the same counter stand 1.1 m apart.
