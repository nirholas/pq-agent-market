// Cloudflare Worker: the Agent Market tools as a hosted MCP server (/mcp) and
// REST API (/v1/tools/<name>, /openapi.json) with a free tier, API keys and
// x402 pay-per-call, via @nirholas/agent-api-kit. Configured in wrangler.jsonc.
import { createWorker } from '@nirholas/agent-api-kit';
import server from './server.js';

export default createWorker(server);
