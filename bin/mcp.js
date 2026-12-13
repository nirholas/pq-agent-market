#!/usr/bin/env node
// Agent Market MCP server over stdio: verify ML-DSA-44 signatures and
// pq-channel vouchers, derive PQ agent account addresses, build x402
// pq-channel terms.
//
//   npx -y @nirholas/pq-agent-market
//
// Hosted, nothing to install: https://pq-agent-market.nirholas-api.workers.dev/mcp
import { serveStdio } from '@nirholas/agent-api-kit/stdio';
import server from '../mcp/server.js';

serveStdio(server);
