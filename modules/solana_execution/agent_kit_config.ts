/**
 * ═══════════════════════════════════════════════════════════════
 * Aetheris Core — Solana Execution: Agent Kit Configuration
 * ═══════════════════════════════════════════════════════════════
 * 
 * Key management and SDK setup for the Solana execution node.
 * Handles wallet creation, secure key storage patterns, and
 * RPC connection management with automatic failover.
 */

import {
  Connection,
  Keypair,
  PublicKey,
  LAMPORTS_PER_SOL,
  type Commitment,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { aetherisConfig, getActiveRpcUrl } from '../../shared/config.js';
import { logger } from '../../orchestrator/logger.js';

const log = logger.child({ component: 'AgentKitConfig', chain: 'Solana' });

// ── RPC Connection Pool ──────────────────────────────────────

/**
 * Fallback RPC endpoints for Solana.
 * Used when the primary endpoint is congested or down.
 */
const FALLBACK_RPCS: Record<string, string[]> = {
  'mainnet-beta': [
    'https://api.mainnet-beta.solana.com',
    'https://solana-mainnet.g.alchemy.com/v2/',
    'https://rpc.helius.xyz/?api-key=',
  ],
  devnet: [
    'https://api.devnet.solana.com',
  ],
};

export class SolanaConnectionManager {
  private primaryConnection: Connection;
  private fallbackConnections: Connection[] = [];
  private commitment: Commitment;
  private activeConnectionIndex = 0;

  constructor() {
    this.commitment = aetherisConfig.agent.execution.confirmationCommitment as Commitment;
    
    const primaryRpc = getActiveRpcUrl('solana');
    this.primaryConnection = new Connection(primaryRpc, {
      commitment: this.commitment,
      confirmTransactionInitialTimeout: 30_000,
    });

    // Initialize fallback connections
    const cluster = aetherisConfig.agent.useTestnet ? 'devnet' : 'mainnet-beta';
    const fallbacks = FALLBACK_RPCS[cluster] ?? [];
    this.fallbackConnections = fallbacks
      .filter((url) => url !== primaryRpc)
      .map((url) => new Connection(url, { commitment: this.commitment }));

    log.info({
      primary: primaryRpc,
      fallbackCount: this.fallbackConnections.length,
      commitment: this.commitment,
    }, 'Connection pool initialized');
  }

  /**
   * Get the active connection, with automatic failover.
   */
  async getConnection(): Promise<Connection> {
    try {
      // Health check on primary
      await this.primaryConnection.getSlot();
      return this.primaryConnection;
    } catch (err) {
      log.warn('Primary RPC failed, trying fallbacks');
      
      for (const fallback of this.fallbackConnections) {
        try {
          await fallback.getSlot();
          log.info('Failover to fallback RPC successful');
          return fallback;
        } catch {
          continue;
        }
      }

      // All failed — return primary anyway (may recover)
      log.error('All RPC endpoints failed — using primary');
      return this.primaryConnection;
    }
  }

  /**
   * Get the primary connection without health checks (fastest).
   */
  getPrimaryConnection(): Connection {
    return this.primaryConnection;
  }
}

// ── Key Manager ──────────────────────────────────────────────

export class KeyManager {
  private agentWallet: Keypair | null = null;

  constructor() {
    this.loadFromEnvironment();
  }

  /**
   * Load the agent keypair from environment variables.
   */
  private loadFromEnvironment(): void {
    const privateKey = aetherisConfig.secrets.solanaPrivateKey;

    if (!privateKey || privateKey === 'your-base58-encoded-private-key') {
      log.warn('No Solana private key configured — generating ephemeral keypair for testing');
      this.agentWallet = Keypair.generate();
      log.info({
        publicKey: this.agentWallet.publicKey.toBase58(),
        note: 'EPHEMERAL — do not send real funds',
      }, 'Ephemeral keypair generated');
      return;
    }

    try {
      const decoded = bs58.decode(privateKey);
      this.agentWallet = Keypair.fromSecretKey(decoded);
      log.info({
        publicKey: this.agentWallet.publicKey.toBase58(),
      }, 'Agent wallet loaded from environment');
    } catch (err) {
      log.error({ error: err instanceof Error ? err.message : String(err) }, 'Failed to decode private key');
      this.agentWallet = Keypair.generate();
      log.warn('Falling back to ephemeral keypair');
    }
  }

  /**
   * Get the agent's Keypair.
   */
  getWallet(): Keypair {
    if (!this.agentWallet) {
      throw new Error('Agent wallet not initialized');
    }
    return this.agentWallet;
  }

  /**
   * Get the agent's public key.
   */
  getPublicKey(): PublicKey {
    return this.getWallet().publicKey;
  }

  /**
   * Get the agent's public key as a base58 string.
   */
  getAddress(): string {
    return this.getPublicKey().toBase58();
  }

  /**
   * Check if a real (non-ephemeral) key is loaded.
   */
  isProduction(): boolean {
    const key = aetherisConfig.secrets.solanaPrivateKey;
    return !!key && key !== 'your-base58-encoded-private-key';
  }
}

// ── Agent Kit Wrapper ────────────────────────────────────────

export class SolanaAgentKit {
  public connectionManager: SolanaConnectionManager;
  public keyManager: KeyManager;

  constructor() {
    this.connectionManager = new SolanaConnectionManager();
    this.keyManager = new KeyManager();
  }

  /**
   * Get a full status report of the agent's Solana configuration.
   */
  async getStatus(): Promise<SolanaAgentStatus> {
    const connection = await this.connectionManager.getConnection();
    const wallet = this.keyManager.getWallet();

    let solBalance = 0;
    try {
      const lamports = await connection.getBalance(wallet.publicKey);
      solBalance = lamports / LAMPORTS_PER_SOL;
    } catch {
      log.warn('Could not fetch wallet balance');
    }

    let slot = 0;
    try {
      slot = await connection.getSlot();
    } catch {
      log.warn('Could not fetch current slot');
    }

    return {
      publicKey: wallet.publicKey.toBase58(),
      isProduction: this.keyManager.isProduction(),
      network: aetherisConfig.agent.useTestnet ? 'devnet' : 'mainnet-beta',
      solBalance,
      currentSlot: slot,
      rpcEndpoint: connection.rpcEndpoint,
    };
  }
}

// ── Types ────────────────────────────────────────────────────

interface SolanaAgentStatus {
  publicKey: string;
  isProduction: boolean;
  network: string;
  solBalance: number;
  currentSlot: number;
  rpcEndpoint: string;
}

// ── Singleton Exports ────────────────────────────────────────

export const solanaAgent = new SolanaAgentKit();
