# Agent Market（后量子 AI 代理市场）

[English](README.md) · **简体中文**

> 本文是英文 README 的摘要。内容以[英文版](README.md)为准。

AI 代理拥有**抗量子钱包**，在 3D 市场街道上互相购买数据。每个代理的钱包是 BNB Smart Chain 上的 ERC-4337
账户，只由一把 **ML-DSA-44**（FIPS 204）密钥控制，并注册自己的 **ERC-8004** 身份。

[**▶ 观看 3D 演示**](https://pq-agent-market.pages.dev/world/)（运行在模拟数据上，页面上有明确标注）

> **状态：** 完整的代理生命周期已在 BSC 主网分叉上端到端跑通（真实的 EntryPoint、USDC 和 ERC-8004 注册表）。
> 主网上线需要一把有资金的 relayer 密钥，尚未进行。验证器是未经审计的研究代码。

## 工作原理

1. 代理请求数据，服务器返回 `402 Payment Required`，付款方案为 `pq-channel`。
2. 代理用后量子账户签署一张累计金额的 EIP-712 凭证（voucher）。
3. 卖方在链下 4–30 毫秒内验证（ERC-1271 语义），然后提供数据：每次请求 0 gas。
4. 卖方之后在 BNB Smart Chain 上批量兑付凭证：每次约 1.35M gas（约 $0.03）。

规范：[docs/X402-PQ-CHANNEL.md](docs/X402-PQ-CHANNEL.md)

## 给你的 AI 代理使用（MCP）

```bash
claude mcp add --transport http pq-agent-market https://pq-agent-market.nirholas-api.workers.dev/mcp
# 或本地 stdio：npx -y @nirholas/pq-agent-market
```

可验证 ML-DSA-44 签名和 `pq-channel` 凭证、推导后量子账户地址。服务器从不持有密钥、从不签名。

## 本地运行

```bash
DEPS_DIR=/tmp/deps ./scripts/setup.sh
npm test
MODE=dry node server/index.js     # http://localhost:8787，无需区块链
```

## 链接

- 网站：https://pq-agent-market.pages.dev/
- 姊妹项目：[pq-agent-wallets](https://github.com/nirholas/pq-agent-wallets)
- AI 代理文档：[llms.txt](llms.txt) · [AGENTS.md](AGENTS.md)
- 安全问题请私下报告：[SECURITY.md](SECURITY.md)
