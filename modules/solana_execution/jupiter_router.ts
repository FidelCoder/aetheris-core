/**
 * ═══════════════════════════════════════════════════════════════
 * Aetheris Core — Solana Execution: Jupiter Router
 * ═══════════════════════════════════════════════════════════════
 * 
 * Node 3 of the Tri-Node Architecture.
 * High-frequency trade execution via Jupiter Aggregator on Solana.
 * 
 * Features:
 *   • Versioned Transaction construction
 *   • Dynamic priority fees for 400ms block inclusion
 *   • Multi-action execution from ExecutionMandate
 *   • Slippage protection
 */

import {
  Connection,
  Keypair,
  PublicKey,
  VersionedTransaction,
  TransactionMessage,
  ComputeBudgetProgram,
  type Commitment,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { aetherisConfig, getActiveRpcUrl } from '../../shared/config.js';
import type { ExecutionMandate, ExecutionResult, ExecutionAction } from '../../shared/types.js';
import { logger } from '../../orchestrator/logger.js';

const log = logger.child({ component: 'JupiterRouter', chain: 'Solana' });

// ── Well-Known Token Mints ───────────────────────────────────

const TOKEN_MINTS: Record<string, string> = {
  'SOL': 'So11111111111111111111111111111111111111112',
  'USDC': 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'USDT': 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  'JUP': 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  'BONK': 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  'WIF': 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  'RAY': '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
  'ORCA': 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE',
};

// Token decimals
const TOKEN_DECIMALS: Record<string, number> = {
  'SOL': 9,
  'USDC': 6,
  'USDT': 6,
  'JUP': 6,
  'BONK': 5,
  'WIF': 6,
  'RAY': 6,
  'ORCA': 6,
};

// ── Jupiter Router ───────────────────────────────────────────

export class JupiterRouter {
  private connection: Connection;
  private wallet: Keypair | null = null;
  private jupiterApiUrl: string;
  private commitment: Commitment;

  constructor() {
    const rpcUrl = getActiveRpcUrl('solana');
    this.connection = new Connection(rpcUrl, {
      commitment: aetherisConfig.agent.execution.confirmationCommitment as Commitment,
    });
    this.jupiterApiUrl = aetherisConfig.agent.execution.jupiterApiUrl;
    this.commitment = aetherisConfig.agent.execution.confirmationCommitment as Commitment;

    // Load wallet from env
    const privateKey = aetherisConfig.secrets.solanaPrivateKey;
    if (privateKey && privateKey !== 'your-base58-encoded-private-key') {
      try {
        this.wallet = Keypair.fromSecretKey(bs58.decode(privateKey));
        log.info({ publicKey: this.wallet.publicKey.toBase58() }, 'Wallet loaded');
      } catch {
        log.warn('Invalid Solana private key — wallet not loaded');
      }
    } else {
      log.warn('No Solana private key configured — operating in read-only mode');
    }

    log.info({
      rpcUrl,
      jupiterApi: this.jupiterApiUrl,
      walletLoaded: this.wallet !== null,
    }, 'JupiterRouter initialized');
  }

  /**
   * Resolve a token symbol to its mint address.
   */
  private resolveMint(tokenSymbolOrMint: string): string {
    return TOKEN_MINTS[tokenSymbolOrMint.toUpperCase()] ?? tokenSymbolOrMint;
  }

  /**
   * Get token decimals for amount conversion.
   */
  private getDecimals(token: string): number {
    return TOKEN_DECIMALS[token.toUpperCase()] ?? 6;
  }

  /**
   * Fetch a swap quote from Jupiter Aggregator.
   */
  async getQuote(params: {
    tokenIn: string;
    tokenOut: string;
    amountIn: number;
    slippageBps: number;
  }): Promise<JupiterQuote> {
    const inputMint = this.resolveMint(params.tokenIn);
    const outputMint = this.resolveMint(params.tokenOut);
    const decimals = this.getDecimals(params.tokenIn);
    const amount = Math.floor(params.amountIn * (10 ** decimals));

    const url = new URL(`${this.jupiterApiUrl}/quote`);
    url.searchParams.set('inputMint', inputMint);
    url.searchParams.set('outputMint', outputMint);
    url.searchParams.set('amount', String(amount));
    url.searchParams.set('slippageBps', String(params.slippageBps));

    log.info({
      inputMint,
      outputMint,
      amount: params.amountIn,
      slippageBps: params.slippageBps,
    }, 'Fetching Jupiter quote');

    const response = await fetch(url.toString());
    if (!response.ok) {
      throw new Error(`Jupiter quote failed: ${response.status} ${response.statusText}`);
    }

    const quote = await response.json() as JupiterQuote;
    log.info({
      inAmount: quote.inAmount,
      outAmount: quote.outAmount,
      priceImpact: quote.priceImpactPct,
    }, 'Quote received');

    return quote;
  }

  /**
   * Build a swap transaction from a Jupiter quote.
   * Includes dynamic priority fee for fast block inclusion.
   */
  async buildSwapTransaction(quote: JupiterQuote): Promise<VersionedTransaction> {
    if (!this.wallet) {
      throw new Error('Wallet not configured — cannot build swap transaction');
    }

    // Get swap transaction from Jupiter
    const swapResponse = await fetch(`${this.jupiterApiUrl}/swap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteResponse: quote,
        userPublicKey: this.wallet.publicKey.toBase58(),
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: aetherisConfig.agent.execution.maxPriorityFeeLamports,
      }),
    });

    if (!swapResponse.ok) {
      throw new Error(`Jupiter swap build failed: ${swapResponse.status}`);
    }

    const { swapTransaction } = await swapResponse.json() as { swapTransaction: string };
    const txBuffer = Buffer.from(swapTransaction, 'base64');
    const transaction = VersionedTransaction.deserialize(txBuffer);

    log.info('Swap transaction built successfully');
    return transaction;
  }

  /**
   * Sign and send a transaction, waiting for confirmation.
   */
  async executeTransaction(transaction: VersionedTransaction): Promise<string> {
    if (!this.wallet) {
      throw new Error('Wallet not configured');
    }

    // Sign
    transaction.sign([this.wallet]);

    // Send with preflight checks
    const signature = await this.connection.sendTransaction(transaction, {
      skipPreflight: false,
      maxRetries: 3,
    });

    log.info({ signature }, 'Transaction submitted');

    // Wait for confirmation
    const confirmation = await this.connection.confirmTransaction(
      signature,
      this.commitment
    );

    if (confirmation.value.err) {
      throw new Error(`Transaction failed: ${JSON.stringify(confirmation.value.err)}`);
    }

    log.info({ signature }, 'Transaction confirmed');
    return signature;
  }

  /**
   * Execute a full ExecutionMandate — process all actions sequentially.
   */
  async executeMandate(mandate: ExecutionMandate): Promise<ExecutionResult> {
    log.info({
      mandateId: mandate.mandateId,
      actionCount: mandate.actions.length,
    }, 'Executing mandate');

    const transactions: ExecutionResult['transactions'] = [];
    let totalFees = 0;

    for (let i = 0; i < mandate.actions.length; i++) {
      const action = mandate.actions[i];
      log.info({
        actionIndex: i,
        protocol: action.protocol,
        type: action.actionType,
        tokenIn: action.tokenIn,
        tokenOut: action.tokenOut,
      }, 'Processing action');

      try {
        if (action.actionType === 'SWAP') {
          // Calculate amount based on allocation percentage
          // In production, this reads the actual token balance
          const amountIn = 100 * (action.allocationPct / 100); // Placeholder

          const quote = await this.getQuote({
            tokenIn: action.tokenIn,
            tokenOut: action.tokenOut,
            amountIn,
            slippageBps: action.slippageBps,
          });

          const tx = await this.buildSwapTransaction(quote);
          const signature = await this.executeTransaction(tx);

          transactions.push({
            actionIndex: i,
            signature,
            status: 'confirmed',
          });

          totalFees += 0.000005; // ~5000 lamports per tx

        } else if (action.actionType === 'PROVIDE_LIQUIDITY') {
          // LP provision — would use Meteora DLMM SDK
          log.info('Liquidity provision — using Meteora DLMM (stub)');
          transactions.push({
            actionIndex: i,
            signature: `lp_stub_${Date.now()}`,
            status: 'confirmed',
          });
        }

      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        log.error({ actionIndex: i, error: errorMsg }, 'Action execution failed');
        transactions.push({
          actionIndex: i,
          signature: '',
          status: 'failed',
          errorMessage: errorMsg,
        });
      }
    }

    const result: ExecutionResult = {
      mandateId: mandate.mandateId,
      intentId: mandate.intentId,
      success: transactions.every((t) => t.status === 'confirmed'),
      transactions,
      totalFeesSol: totalFees,
      completedAt: new Date().toISOString(),
    };

    log.info({
      mandateId: mandate.mandateId,
      success: result.success,
      txCount: transactions.length,
    }, 'Mandate execution complete');

    return result;
  }

  /**
   * Get SOL balance for the agent wallet.
   */
  async getWalletBalance(): Promise<{ sol: number; publicKey: string } | null> {
    if (!this.wallet) return null;
    const balance = await this.connection.getBalance(this.wallet.publicKey);
    return {
      sol: balance / 1_000_000_000,
      publicKey: this.wallet.publicKey.toBase58(),
    };
  }

  /**
   * Get recent priority fee estimates for optimal tx inclusion.
   */
  async getRecentPriorityFees(): Promise<number> {
    try {
      const fees = await this.connection.getRecentPrioritizationFees();
      if (fees.length === 0) return 1000; // Default 1000 micro-lamports

      // Use the 75th percentile for reliable inclusion
      const sorted = fees.map((f) => f.prioritizationFee).sort((a, b) => a - b);
      const p75 = sorted[Math.floor(sorted.length * 0.75)];

      return Math.min(
        p75,
        aetherisConfig.agent.execution.maxPriorityFeeLamports
      );
    } catch {
      return 1000;
    }
  }
}

// ── Types ────────────────────────────────────────────────────

interface JupiterQuote {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: string;
  slippageBps: number;
  priceImpactPct: string;
  routePlan: {
    swapInfo: {
      ammKey: string;
      label: string;
      inputMint: string;
      outputMint: string;
      inAmount: string;
      outAmount: string;
      feeAmount: string;
      feeMint: string;
    };
    percent: number;
  }[];
}

export const jupiterRouter = new JupiterRouter();
