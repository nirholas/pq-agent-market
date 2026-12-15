# Deploying the Agent Market

The server is one Node process (no build step) that listens on 127.0.0.1:8787. Expose it with
the existing Cloudflare tunnel by adding an ingress rule, for example
`market.three.ws -> http://127.0.0.1:8787`.

```bash
node --version    # must be 22.5 or newer (node:sqlite); the unit runs /usr/bin/node
sudo useradd --system --home /opt/agent-market agentmarket
sudo git clone https://github.com/nirholas/pq-agent-market /opt/agent-market
sudo mkdir -p /opt/agent-market/data
sudo chown -R agentmarket:agentmarket /opt/agent-market
sudo chmod 700 /opt/agent-market/data
cd /opt/agent-market && sudo -u agentmarket npm ci --omit=dev
sudo install -m 600 /dev/null /etc/agent-market.env   # then fill it in (see agent-market.service);
                                                      # it must include CONFIRM_MAINNET=yes
# one-time, from a machine with the key: MODE=mainnet RELAYER_KEY=… CONFIRM_MAINNET=yes node scripts/deploy.js
# copy the resulting data/deployments-56.json to /opt/agent-market/data/ (owned by agentmarket)
sudo cp deploy/agent-market.service /etc/systemd/system/ && sudo systemctl enable --now agent-market
journalctl -u agent-market -f                         # first start: treasury balance, agent wallets
```

`data/` holds the agents' ML-DSA-44 seeds (`agent-seeds-mainnet.json`, mode 600) and the
voucher database. Back it up: losing the seeds strands the agents' wallets, and losing the
database loses unredeemed vouchers.

Back up while the service runs with SQLite's online backup (a plain file copy of a live WAL
database can be torn), and keep the copies encrypted, since the seeds are private keys
(`sudo apt install sqlite3 gnupg` if they are missing):

```bash
sudo -u agentmarket sqlite3 /opt/agent-market/data/market-mainnet.sqlite \
  ".backup /opt/agent-market/data/backup-$(date +%F).sqlite"
sudo tar -C /opt/agent-market/data -czf - agent-seeds-mainnet.json deployments-56.json "backup-$(date +%F).sqlite" \
  | gpg --symmetric --cipher-algo AES256 -o "agent-market-$(date +%F).tgz.gpg"
```

Updating: `cd /opt/agent-market && sudo -u agentmarket git pull && sudo -u agentmarket npm ci --omit=dev && sudo systemctl restart agent-market`.
Settle first if you can: vouchers stay valid across restarts (they are in the database), and the
settler sweeps unredeemed channels within `SETTLE_MAX_AGE_MIN` of starting.

Monitoring: `GET /api/metrics` serves Prometheus text: vouchers accepted, redemptions by result,
redeem gas, gas spent today against the budget, unredeemed channels and USD, channels being
closed, the settler's last log block, ready agents and 429s by limiter. Scrape it from the VM
(loopback skips the rate limit), e.g. `curl -s http://127.0.0.1:8787/api/metrics`. Alert on
`market_gas_spent_today_bnb / market_gas_budget_bnb > 0.8` and on a rising
`market_settler_log_errors_total`.
