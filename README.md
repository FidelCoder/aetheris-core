# Aetheris Core

> **Autonomous Cross-Chain AI Agent Orchestration Framework**

Aetheris Core is a decentralized, multi-agent orchestration system that distributes AI agent logic across the chains best suited for specific tasks. It solves the fragmentation of the L1/L2 ecosystem using a **Tri-Node Architecture**:

```
┌─────────────────┐     ┌──────────────────────┐     ┌───────────────────┐
│   BASE (L2)     │────▶│   ARBITRUM (L2)      │────▶│    SOLANA         │
│                 │     │                      │     │                   │
│ • Farcaster     │     │ • Stylus (Rust)      │     │ • Jupiter         │
│   Frames        │     │ • Risk Engine        │     │   Aggregator      │
│ • Smart Wallet  │     │ • Monte Carlo Sims   │     │ • Meteora DLMM    │
│ • Intent Input  │     │ • Strategy Approval  │     │ • Sub-second Exec │
└─────────────────┘     └──────────────────────┘     └───────────────────┘
     Identity                  Compute                    Execution
```

## The Intent Lifecycle

1. **Ingestion** — User submits natural language prompt via Farcaster Frame on Base
2. **Translation** — LLM converts prompt to strict `UserIntent` JSON
3. **Validation** — Arbitrum Stylus contract runs risk model, outputs `ExecutionMandate`
4. **Execution** — Solana agent performs sub-second token swaps via Jupiter
5. **Reporting** — Results indexed and pushed back to user's Frame on Base

## Quick Start

```bash
# Clone
git clone https://github.com/FidelCoder/aetheris-core.git
cd aetheris-core

# Configure
cp .env.example .env
# Edit .env with your API keys and RPC endpoints

# Install & Run
npm install
npm run dev
```

## Architecture

| Component | Chain | Tech Stack | Purpose |
|-----------|-------|------------|---------|
| Identity Gateway | Base | Farcaster Frames, Coinbase Smart Wallet | User interaction & onboarding |
| Risk Engine | Arbitrum | Stylus (Rust), Aave/GMX feeds | Verifiable risk computation |
| Execution Engine | Solana | Jupiter, Meteora DLMM | High-frequency trade execution |
| Orchestrator | Off-chain | Node.js, MCP, OpenAI | Central coordination & LLM |

## API

### Submit Intent
```bash
POST /api/v1/intents
{
  "userId": "12345",
  "prompt": "Allocate $500 to low-risk yield, but snipe SOL dips"
}
```

### Check Status
```bash
GET /api/v1/intents/:intentId
```

## Project Structure

```
/aetheris-core
├── /orchestrator            # Central Node.js Server
│   ├── server.ts            # Main execution loop
│   ├── mcp_tools.ts         # MCP tool definitions
│   ├── intent_parser.ts     # LLM prompt-to-JSON
│   └── logger.ts            # Structured logging
├── /modules
│   ├── /base_identity       # Base integration
│   │   ├── frame_server.ts  # Farcaster Frame API
│   │   └── smart_wallet.ts  # Coinbase AA integration
│   ├── /arbitrum_compute    # Arbitrum integration
│   │   ├── src/lib.rs       # Stylus Rust contract
│   │   └── Cargo.toml       # Rust dependencies
│   └── /solana_execution    # Solana integration
│       ├── jupiter_router.ts # Trade execution
│       └── agent_kit_config.ts # Key management
├── /shared
│   ├── types.ts             # Shared TypeScript interfaces
│   ├── config.ts            # Config loader
│   └── config.yaml          # System configuration
└── .github/workflows/ci.yml # CI/CD pipeline
```

## License

MIT
