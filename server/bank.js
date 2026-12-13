// One agent's money: deploying its PQ wallet, topping up its channels, and
// reading balances. Every on-chain step is an ML-DSA-44 signed UserOperation.
import { encodeFunctionData, parseEventLogs, formatEther } from 'viem';
import { ERC20_ABI, IDENTITY_ABI, txUrl, usd, toWei } from '../lib/chain.js';
import { CHANNEL_ABI } from '../lib/x402-pq.js';
import { sendBnb, sendUsdc, treasuryUsdc } from '../lib/funding.js';

const MAX = 2n ** 256n - 1n;

export class Bank {
	constructor({ agent, wallet, cfg, clients, store, bus, settler, env = process.env }) {
		this.agent = agent;
		this.wallet = wallet;
		this.cfg = cfg;
		this.clients = clients;
		this.pub = clients.pub;
		this.store = store;
		this.bus = bus;
		this.settler = settler;
		this.agentBnb = BigInt(Math.round(Number(env.AGENT_BNB || 0.003) * 1e18));
		this.agentUsdc = toWei(Number(env.AGENT_USDC || 0.3));
		this.chunk = toWei(Number(env.DEPOSIT_CHUNK_USD || 0.05));
		this.register = env.REGISTER_ERC8004 !== '0';
		this.ready = false;
		this.lock = Promise.resolve();
		this.deposits = new Map();
		// dry mode keeps simulated balances so the world still reads sensibly
		this.dry = cfg.mode === 'dry' ? { usdc: 1, bnb: 0 } : null;
		this.balances = { usdc: this.dry ? '1.0000' : '…', bnb: this.dry ? '0' : '…' };
	}

	_serial(fn) {
		const next = this.lock.then(fn, fn);
		this.lock = next.catch(() => {});
		return next;
	}

	_record(kind, r) {
		this.store.addSettlement({ kind, agentId: this.agent.def.id, txHash: r.txHash, gasUsed: r.gasUsed, gasCost: r.actualGasCost });
		this.bus.market({ type: 'userop', agentId: this.agent.def.id, kind, userOpHash: r.userOpHash, txHash: r.txHash, url: txUrl(this.cfg, r.txHash), gasUsed: r.gasUsed.toString() });
	}

	/** Fund, deploy, register on ERC-8004 and approve the channel, once. */
	ensureReady() {
		return this._serial(async () => {
			if (this.ready || this.dry) return (this.ready = true);
			if (await this.wallet.isDeployed()) {
				if (!this.agent.erc8004Id && this.register) await this.recoverIdentity();
				this.ready = true;
				return true;
			}
			if (!this.settler.withinBudget()) throw new Error('daily gas budget reached; wallet deployment waits');
			await this.wallet.assertAddressMatchesFactory();
			const { relayer } = this.clients;
			const bnb = await this.pub.getBalance({ address: this.wallet.address });
			if (bnb < this.agentBnb) await sendBnb(this.cfg, this.clients, this.wallet.address, this.agentBnb - bnb);
			const usdcBal = await this.usdcOf(this.wallet.address);
			if (usdcBal < this.agentUsdc) {
				const need = this.agentUsdc - usdcBal;
				if ((await treasuryUsdc(this.cfg, this.pub, relayer.address)) < need) throw new Error(`treasury ${relayer.address} has too little USDC to fund ${this.agent.def.name}`);
				await sendUsdc(this.cfg, this.clients, this.wallet.address, need);
			}
			const calls = [{ to: this.cfg.usdc, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [this.cfg.contracts.channel, MAX] }) }];
			if (this.register) {
				calls.unshift({
					to: this.cfg.identityRegistry,
					data: encodeFunctionData({ abi: IDENTITY_ABI, functionName: 'register', args: [`${this.cfg.publicUrl}/agents/${this.agent.def.id}.json`] }),
				});
			}
			const r = await this.wallet.execute(calls);
			const reg = parseEventLogs({ abi: IDENTITY_ABI, logs: r.receipt.logs }).find((e) => e.eventName === 'Registered');
			if (reg) this.agent.erc8004Id = reg.args.agentId.toString();
			this.store.putAgent(this.agent.def.id, { erc8004_id: this.agent.erc8004Id ?? null, deployed_tx: r.txHash });
			this._record('deploy', r);
			this.ready = true;
			await this.refresh();
			return true;
		});
	}

	/**
	 * Find the ERC-8004 token this wallet registered (after a restart or lost
	 * state): from the deploy transaction if we know it, otherwise by scanning the
	 * registry's mint events to this wallet over the last ~200k blocks.
	 */
	async recoverIdentity() {
		const found = (logs) => {
			const ev = parseEventLogs({ abi: IDENTITY_ABI, logs }).find(
				(e) => e.eventName === 'Transfer' && e.args.to?.toLowerCase() === this.wallet.address.toLowerCase() && BigInt(e.args.from) === 0n,
			);
			if (!ev) return false;
			this.agent.erc8004Id = ev.args.tokenId.toString();
			this.store.putAgent(this.agent.def.id, { erc8004_id: this.agent.erc8004Id });
			return true;
		};
		try {
			const tx = this.store.getAgent(this.agent.def.id)?.deployed_tx;
			if (tx && found((await this.pub.getTransactionReceipt({ hash: tx })).logs)) return;
			const head = await this.pub.getBlockNumber();
			const transfer = IDENTITY_ABI.find((x) => x.type === 'event' && x.name === 'Transfer');
			for (let to = head; to > head - 200_000n && to > 0n; to -= 5_000n) {
				const logs = await this.pub.getLogs({ address: this.cfg.identityRegistry, event: transfer, args: { from: '0x0000000000000000000000000000000000000000', to: this.wallet.address }, fromBlock: to - 4_999n, toBlock: to });
				if (found(logs)) return;
			}
		} catch {
			// leave unknown rather than guess
		}
	}

	async usdcOf(address) {
		return this.pub.readContract({ address: this.cfg.usdc, abi: ERC20_ABI, functionName: 'balanceOf', args: [address] });
	}

	/** Make sure the channel to `payee` holds at least `needed` in total deposits. */
	ensureDeposit(payee, needed) {
		if (this.dry) return Promise.resolve();
		return this._serial(async () => {
			const k = payee.toLowerCase();
			let dep = this.deposits.get(k);
			if (dep === undefined || dep < needed) {
				const c = await this.pub.readContract({ address: this.cfg.contracts.channel, abi: CHANNEL_ABI, functionName: 'channel', args: [this.wallet.address, payee, this.cfg.usdc] });
				dep = c.deposit;
			}
			if (dep >= needed) {
				this.deposits.set(k, dep);
				return;
			}
			if (!this.settler.withinBudget()) throw new Error('daily gas budget reached; no channel top-ups until tomorrow');
			const amount = needed - dep > this.chunk ? needed - dep : this.chunk;
			const bal = await this.usdcOf(this.wallet.address);
			if (bal < amount) {
				const top = amount - bal + this.chunk;
				if ((await treasuryUsdc(this.cfg, this.pub, this.clients.relayer.address)) < top) throw new Error('treasury is out of USDC');
				await sendUsdc(this.cfg, this.clients, this.wallet.address, top);
			}
			const r = await this.wallet.execute([
				{ to: this.cfg.contracts.channel, data: encodeFunctionData({ abi: CHANNEL_ABI, functionName: 'deposit', args: [payee, this.cfg.usdc, amount] }) },
			]);
			this.deposits.set(k, dep + amount);
			this._record('deposit', r);
			this.refresh().catch(() => {});
		});
	}

	onSpend(amountUsd) {
		if (this.dry) {
			this.dry.usdc -= amountUsd;
			this.balances.usdc = this.dry.usdc.toFixed(4);
		}
	}

	onEarn(amountUsd) {
		if (this.dry) {
			this.dry.usdc += amountUsd;
			this.balances.usdc = this.dry.usdc.toFixed(4);
		}
	}

	async refresh() {
		if (this.dry || !this.pub) return this.balances;
		const [u, b] = await Promise.all([this.usdcOf(this.wallet.address), this.pub.getBalance({ address: this.wallet.address })]);
		this.balances = { usdc: usd(u).toFixed(4), bnb: Number(formatEther(b)).toFixed(5) };
		return this.balances;
	}
}
