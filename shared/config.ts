/**
 * ═══════════════════════════════════════════════════════════════
 * Aetheris Core — Configuration Loader
 * ═══════════════════════════════════════════════════════════════
 * 
 * Loads config.yaml and merges with environment variable
 * overrides. Environment variables take precedence.
 */

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { config as loadDotenv } from 'dotenv';

// Load .env file
loadDotenv();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ── Types ────────────────────────────────────────────────────

interface ChainConfig {
  rpcUrl: string;
  chainId?: number;
  cluster?: string;
  blockExplorer?: string;
}

interface AetherisConfig {
  server: {
    port: number;
    host: string;
    env: string;
  };
  logging: {
    level: string;
    pretty: boolean;
  };
  chains: {
    base: { mainnet: ChainConfig; testnet: ChainConfig };
    arbitrum: { mainnet: ChainConfig; testnet: ChainConfig };
    solana: { mainnet: ChainConfig; devnet: ChainConfig };
  };
  agent: {
    useTestnet: boolean;
    maxRetries: number;
    intentTimeoutMs: number;
    riskEngine: {
      maxRiskScore: number;
      defaultSlippageBps: number;
      volatilityThreshold: number;
    };
    execution: {
      maxPriorityFeeLamports: number;
      confirmationCommitment: string;
      jupiterApiUrl: string;
    };
  };
  llm: {
    provider: string;
    model: string;
    temperature: number;
    maxTokens: number;
    systemPromptVersion: string;
  };
  farcaster: {
    hubUrl: string;
    frameBaseUrl: string;
  };
  // Runtime-injected secrets (from .env)
  secrets: {
    openaiApiKey: string;
    solanaPrivateKey: string;
    coinbaseProjectId: string;
    farcasterSignerUuid: string;
    arbitrumRiskContractAddress: string;
  };
}

// ── Loader ───────────────────────────────────────────────────

function loadConfig(): AetherisConfig {
  const configPath = resolve(__dirname, 'config.yaml');
  const raw = readFileSync(configPath, 'utf-8');
  const yaml = parseYaml(raw) as Omit<AetherisConfig, 'secrets'>;

  // Apply environment variable overrides
  const config: AetherisConfig = {
    ...yaml,
    server: {
      ...yaml.server,
      port: parseInt(process.env.PORT ?? String(yaml.server.port), 10),
      env: process.env.NODE_ENV ?? yaml.server.env,
    },
    logging: {
      ...yaml.logging,
      level: process.env.LOG_LEVEL ?? yaml.logging.level,
    },
    chains: {
      base: {
        mainnet: {
          ...yaml.chains.base.mainnet,
          rpcUrl: process.env.BASE_RPC_URL ?? yaml.chains.base.mainnet.rpcUrl,
        },
        testnet: {
          ...yaml.chains.base.testnet,
          rpcUrl: process.env.BASE_TESTNET_RPC_URL ?? yaml.chains.base.testnet.rpcUrl,
        },
      },
      arbitrum: {
        mainnet: {
          ...yaml.chains.arbitrum.mainnet,
          rpcUrl: process.env.ARBITRUM_RPC_URL ?? yaml.chains.arbitrum.mainnet.rpcUrl,
        },
        testnet: {
          ...yaml.chains.arbitrum.testnet,
          rpcUrl: process.env.ARBITRUM_TESTNET_RPC_URL ?? yaml.chains.arbitrum.testnet.rpcUrl,
        },
      },
      solana: {
        mainnet: {
          ...yaml.chains.solana.mainnet,
          rpcUrl: process.env.SOLANA_RPC_URL ?? yaml.chains.solana.mainnet.rpcUrl,
        },
        devnet: {
          ...yaml.chains.solana.devnet,
          rpcUrl: process.env.SOLANA_DEVNET_RPC_URL ?? yaml.chains.solana.devnet.rpcUrl,
        },
      },
    },
    agent: {
      ...yaml.agent,
      useTestnet: process.env.USE_TESTNET === 'true' || yaml.agent.useTestnet,
    },
    llm: {
      ...yaml.llm,
      model: process.env.OPENAI_MODEL ?? yaml.llm.model,
    },
    // Secrets from .env only — never in YAML
    secrets: {
      openaiApiKey: process.env.OPENAI_API_KEY ?? '',
      solanaPrivateKey: process.env.SOLANA_PRIVATE_KEY ?? '',
      coinbaseProjectId: process.env.COINBASE_PROJECT_ID ?? '',
      farcasterSignerUuid: process.env.FARCASTER_SIGNER_UUID ?? '',
      arbitrumRiskContractAddress: process.env.ARBITRUM_RISK_CONTRACT_ADDRESS ?? '',
    },
  };

  return config;
}

// ── Singleton Export ─────────────────────────────────────────

export const aetherisConfig = loadConfig();
export type { AetherisConfig, ChainConfig };

/**
 * Get the active RPC URL for a chain based on testnet toggle.
 */
export function getActiveRpcUrl(chain: 'base' | 'arbitrum' | 'solana'): string {
  const useTestnet = aetherisConfig.agent.useTestnet;
  
  switch (chain) {
    case 'base':
      return useTestnet
        ? aetherisConfig.chains.base.testnet.rpcUrl
        : aetherisConfig.chains.base.mainnet.rpcUrl;
    case 'arbitrum':
      return useTestnet
        ? aetherisConfig.chains.arbitrum.testnet.rpcUrl
        : aetherisConfig.chains.arbitrum.mainnet.rpcUrl;
    case 'solana':
      return useTestnet
        ? aetherisConfig.chains.solana.devnet.rpcUrl
        : aetherisConfig.chains.solana.mainnet.rpcUrl;
  }
}
