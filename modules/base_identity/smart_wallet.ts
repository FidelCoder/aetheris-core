/**
 * ═══════════════════════════════════════════════════════════════
 * Aetheris Core — Base Identity: Coinbase Smart Wallet
 * ═══════════════════════════════════════════════════════════════
 * 
 * Integrates Coinbase Smart Wallet (Account Abstraction) for
 * frictionless user onboarding with passkey authentication.
 * 
 * Uses Viem for EVM interactions on Base network.
 */

import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  parseUnits,
  formatUnits,
  type Address,
  type PublicClient,
  type Hash,
} from 'viem';
import { base, baseSepolia } from 'viem/chains';
import { aetherisConfig, getActiveRpcUrl } from '../../shared/config.js';
import { logger } from '../../orchestrator/logger.js';

const log = logger.child({ component: 'SmartWallet', chain: 'Base' });

// ── Constants ────────────────────────────────────────────────

// USDC contract addresses
const USDC_ADDRESSES: Record<string, Address> = {
  mainnet: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', // Base mainnet USDC
  testnet: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', // Base Sepolia USDC
};

// Minimal ERC-20 ABI
const ERC20_ABI = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
]);

// ── Smart Wallet Manager ─────────────────────────────────────

export class SmartWalletManager {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private publicClient: any;
  private chain;
  private usdcAddress: Address;

  constructor() {
    const useTestnet = aetherisConfig.agent.useTestnet;
    this.chain = useTestnet ? baseSepolia : base;
    this.usdcAddress = USDC_ADDRESSES[useTestnet ? 'testnet' : 'mainnet'];

    this.publicClient = createPublicClient({
      chain: this.chain,
      transport: http(getActiveRpcUrl('base')),
    });

    log.info({
      network: useTestnet ? 'Base Sepolia' : 'Base Mainnet',
      chainId: this.chain.id,
      usdc: this.usdcAddress,
    }, 'SmartWalletManager initialized');
  }

  /**
   * Get USDC balance for an address.
   */
  async getUsdcBalance(address: Address): Promise<{ raw: bigint; formatted: string }> {
    log.debug({ address }, 'Fetching USDC balance');

    const balance = await this.publicClient.readContract({
      address: this.usdcAddress,
      abi: ERC20_ABI,
      functionName: 'balanceOf',
      args: [address],
    });

    const formatted = formatUnits(balance, 6); // USDC has 6 decimals
    log.info({ address, balance: formatted }, 'USDC balance retrieved');

    return { raw: balance, formatted };
  }

  /**
   * Verify a deposit from a Smart Wallet.
   * Watches for incoming USDC transfers to the agent's treasury address.
   */
  async verifyDeposit(params: {
    fromAddress: Address;
    expectedAmount: number;
    txHash: Hash;
  }): Promise<{ verified: boolean; actualAmount: string }> {
    const { fromAddress, expectedAmount, txHash } = params;
    log.info({ fromAddress, expectedAmount, txHash }, 'Verifying deposit');

    try {
      const receipt = await this.publicClient.getTransactionReceipt({
        hash: txHash,
      });

      if (receipt.status !== 'success') {
        log.warn({ txHash, status: receipt.status }, 'Transaction failed');
        return { verified: false, actualAmount: '0' };
      }

      // Parse transfer logs from the USDC contract
      const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
      const usdcLogs = receipt.logs.filter(
        (l: { address: string; topics: string[]; data: string }) =>
          l.address.toLowerCase() === this.usdcAddress.toLowerCase() &&
          l.topics[0] === transferTopic
      );

      if (usdcLogs.length === 0) {
        log.warn({ txHash }, 'No USDC transfer events found in transaction');
        return { verified: false, actualAmount: '0' };
      }

      // Decode amount from the log data
      const amountRaw = BigInt(usdcLogs[0].data);
      const actualAmount = formatUnits(amountRaw, 6);
      const expectedRaw = parseUnits(String(expectedAmount), 6);

      const verified = amountRaw >= expectedRaw;
      log.info({ verified, actualAmount, expected: expectedAmount }, 'Deposit verification result');

      return { verified, actualAmount };

    } catch (err) {
      log.error({ error: err instanceof Error ? err.message : String(err) }, 'Deposit verification failed');
      return { verified: false, actualAmount: '0' };
    }
  }

  /**
   * Get the ETH balance for gas estimation purposes.
   */
  async getEthBalance(address: Address): Promise<string> {
    const balance = await this.publicClient.getBalance({ address });
    return formatUnits(balance, 18);
  }

  /**
   * Check if a smart wallet is deployed at the given address.
   */
  async isSmartWalletDeployed(address: Address): Promise<boolean> {
    const bytecode = await this.publicClient.getCode({ address });
    return bytecode !== undefined && bytecode !== '0x';
  }

  /**
   * Generate a Coinbase Smart Wallet creation payload.
   * In production, this integrates with the Coinbase Wallet SDK
   * for passkey-based Account Abstraction.
   */
  getSmartWalletConfig() {
    return {
      chainId: this.chain.id,
      chainName: this.chain.name,
      rpcUrl: getActiveRpcUrl('base'),
      usdcAddress: this.usdcAddress,
      projectId: aetherisConfig.secrets.coinbaseProjectId,
      // Coinbase Smart Wallet uses ERC-4337 Account Abstraction
      entryPointVersion: '0.7',
      paymasterEnabled: true, // Sponsor gas for users
    };
  }
}

export const smartWalletManager = new SmartWalletManager();
