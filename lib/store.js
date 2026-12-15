// Durable state in one SQLite file (node:sqlite, built into Node >= 22.5).
//   vouchers_in   seller side: the latest voucher accepted per channel
//   vouchers_out  buyer side: the cumulative total each agent has signed per channel
//   pq_keys       ML-DSA-44 public keys proven to control an account
//   settlements   on-chain redemptions and UserOperations, for the ledger
//   spend         per-agent daily spend, for the caps

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

export class Store {
	constructor(file) {
		const path = file instanceof URL ? fileURLToPath(file) : file;
		if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
		this.db = new DatabaseSync(path);
		this.db.exec(`
			PRAGMA journal_mode = WAL;
			PRAGMA busy_timeout = 5000;
			CREATE TABLE IF NOT EXISTS vouchers_in (
				payer TEXT NOT NULL, payee TEXT NOT NULL, token TEXT NOT NULL,
				cumulative TEXT NOT NULL, signature TEXT NOT NULL,
				redeemed TEXT NOT NULL DEFAULT '0', since_redeem INTEGER NOT NULL DEFAULT 0,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (payer, payee, token));
			CREATE TABLE IF NOT EXISTS vouchers_out (
				payer TEXT NOT NULL, payee TEXT NOT NULL, token TEXT NOT NULL,
				cumulative TEXT NOT NULL, updated_at INTEGER NOT NULL,
				PRIMARY KEY (payer, payee, token));
			CREATE TABLE IF NOT EXISTS pq_keys (account TEXT PRIMARY KEY, public_key TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS settlements (
				id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL,
				payer TEXT, payee TEXT, agent_id TEXT, amount TEXT,
				tx_hash TEXT, gas_used TEXT, gas_cost TEXT, at INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS spend (agent_id TEXT NOT NULL, day TEXT NOT NULL, usd REAL NOT NULL, PRIMARY KEY (agent_id, day));
			CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, erc8004_id TEXT, deployed_tx TEXT);
		`);
	}

	static key(a) {
		return a.toLowerCase();
	}

	// ---- seller side
	getIn(payer, payee, token) {
		return this.db
			.prepare('SELECT * FROM vouchers_in WHERE payer = ? AND payee = ? AND token = ?')
			.get(Store.key(payer), Store.key(payee), Store.key(token));
	}

	/** Accept a voucher only if it raises the cumulative total (compare-and-swap). */
	acceptIn(payer, payee, token, prevCumulative, cumulative, signature) {
		const k = [Store.key(payer), Store.key(payee), Store.key(token)];
		const now = Date.now();
		const row = this.getIn(payer, payee, token);
		if (!row) {
			this.db
				.prepare('INSERT INTO vouchers_in (payer, payee, token, cumulative, signature, updated_at, since_redeem) VALUES (?, ?, ?, ?, ?, ?, 1)')
				.run(...k, cumulative.toString(), signature, now);
			return true;
		}
		const r = this.db
			.prepare('UPDATE vouchers_in SET cumulative = ?, signature = ?, updated_at = ?, since_redeem = since_redeem + 1 WHERE payer = ? AND payee = ? AND token = ? AND cumulative = ?')
			.run(cumulative.toString(), signature, now, ...k, prevCumulative.toString());
		return r.changes === 1;
	}

	markRedeemed(payer, payee, token, cumulative) {
		this.db
			.prepare('UPDATE vouchers_in SET redeemed = ?, since_redeem = 0 WHERE payer = ? AND payee = ? AND token = ?')
			.run(cumulative.toString(), Store.key(payer), Store.key(payee), Store.key(token));
	}

	unredeemed() {
		return this.db.prepare('SELECT * FROM vouchers_in').all().filter((r) => BigInt(r.cumulative) > BigInt(r.redeemed));
	}

	// ---- buyer side
	getOut(payer, payee, token) {
		const r = this.db
			.prepare('SELECT cumulative FROM vouchers_out WHERE payer = ? AND payee = ? AND token = ?')
			.get(Store.key(payer), Store.key(payee), Store.key(token));
		return r ? BigInt(r.cumulative) : 0n;
	}

	setOut(payer, payee, token, cumulative) {
		this.db
			.prepare('INSERT INTO vouchers_out (payer, payee, token, cumulative, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(payer, payee, token) DO UPDATE SET cumulative = excluded.cumulative, updated_at = excluded.updated_at')
			.run(Store.key(payer), Store.key(payee), Store.key(token), cumulative.toString(), Date.now());
	}

	// ---- keys
	getKey(account) {
		return this.db.prepare('SELECT public_key FROM pq_keys WHERE account = ?').get(Store.key(account))?.public_key ?? null;
	}

	deleteKey(account) {
		this.db.prepare('DELETE FROM pq_keys WHERE account = ?').run(Store.key(account));
	}

	putKey(account, publicKeyHex) {
		this.db.prepare('INSERT OR REPLACE INTO pq_keys (account, public_key) VALUES (?, ?)').run(Store.key(account), publicKeyHex);
	}

	// ---- ledger
	addSettlement(s) {
		this.db
			.prepare('INSERT INTO settlements (kind, payer, payee, agent_id, amount, tx_hash, gas_used, gas_cost, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
			.run(s.kind, s.payer ?? null, s.payee ?? null, s.agentId ?? null, s.amount?.toString() ?? null, s.txHash ?? null, s.gasUsed?.toString() ?? null, s.gasCost?.toString() ?? null, s.at ?? Date.now());
	}

	settlements(limit = 50) {
		return this.db.prepare('SELECT * FROM settlements ORDER BY id DESC LIMIT ?').all(limit);
	}

	settledTotal() {
		const rows = this.db.prepare("SELECT amount FROM settlements WHERE kind = 'redeem' AND amount IS NOT NULL").all();
		return Number(rows.reduce((n, r) => n + BigInt(r.amount), 0n)) / 1e18;
	}

	settlementCount(kind) {
		return this.db.prepare('SELECT COUNT(*) AS n FROM settlements WHERE kind = ?').get(kind).n;
	}

	gasCostSince(ms) {
		const rows = this.db.prepare('SELECT gas_cost FROM settlements WHERE at >= ? AND gas_cost IS NOT NULL').all(ms);
		return rows.reduce((n, r) => n + BigInt(r.gas_cost), 0n);
	}

	// ---- spend caps
	addSpend(agentId, usd) {
		const day = new Date().toISOString().slice(0, 10);
		this.db
			.prepare('INSERT INTO spend (agent_id, day, usd) VALUES (?, ?, ?) ON CONFLICT(agent_id, day) DO UPDATE SET usd = usd + excluded.usd')
			.run(agentId, day, usd);
	}

	spentToday(agentId) {
		const day = new Date().toISOString().slice(0, 10);
		return this.db.prepare('SELECT usd FROM spend WHERE agent_id = ? AND day = ?').get(agentId, day)?.usd ?? 0;
	}

	// ---- agents
	getAgent(id) {
		return this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) ?? null;
	}

	putAgent(id, fields) {
		const cur = this.getAgent(id) || {};
		const next = { ...cur, ...fields };
		this.db
			.prepare('INSERT OR REPLACE INTO agents (id, erc8004_id, deployed_tx) VALUES (?, ?, ?)')
			.run(id, next.erc8004_id ?? null, next.deployed_tx ?? null);
	}
}
