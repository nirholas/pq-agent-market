# Deploying the Agent Market

The server is one Node process (no build step) that listens on 127.0.0.1:8787. Expose it with
the existing Cloudflare tunnel by adding an ingress rule, for example
`market.three.ws -> http://127.0.0.1:8787`.

```bash
sudo useradd --system --home /opt/agent-market agentmarket
sudo git clone https://github.com/nirholas/pq-agent-market /opt/agent-market
cd /opt/agent-market && sudo -u agentmarket npm ci --omit=dev
sudo install -m 600 /dev/null /etc/agent-market.env   # then fill it in (see agent-market.service)
# one-time, from a machine with the key: MODE=mainnet RELAYER_KEY=… CONFIRM_MAINNET=yes node scripts/deploy.js
# copy the resulting data/deployments-56.json to /opt/agent-market/data/
sudo cp deploy/agent-market.service /etc/systemd/system/ && sudo systemctl enable --now agent-market
```

`data/` holds the agents' ML-DSA-44 seeds (`agent-seeds-mainnet.json`, mode 600) and the
voucher database. Back it up: losing the seeds strands the agents' wallets, and losing the
database loses unredeemed vouchers.
