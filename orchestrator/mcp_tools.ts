/**
 * ═══════════════════════════════════════════════════════════════
 * Aetheris Core — MCP Tools
 * ═══════════════════════════════════════════════════════════════
 * 
 * Model Context Protocol (MCP) server that exposes blockchain
 * state tools to the LLM. This gives the AI agent real-time
 * awareness of on-chain conditions.
 * 
 * Tools:
 *   1. read_solana_liquidity  — Fetch liquidity data from Jupiter/Meteora
 *   2. run_arbitrum_risk_sim  — Trigger risk calculation on Arbitrum
 *   3. push_farcaster_notification — Send status update to user
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { aetherisConfig, getActiveRpcUrl } from '../shared/config.js';
import { logger } from './logger.js';

const log = logger.child({ component: 'MCPTools' });

// ── Tool Definitions ─────────────────────────────────────────

const TOOLS = [
  {
    name: 'read_solana_liquidity',
    description: 'Fetch current liquidity and price data for a token pair from Jupiter Aggregator on Solana. Returns best routes, available liquidity, and estimated price impact.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        tokenIn: {
          type: 'string',
          description: 'Input token mint address or symbol (e.g., "USDC", "So11111111111111111111111111111111111111112")',
        },
        tokenOut: {
          type: 'string',
          description: 'Output token mint address or symbol (e.g., "SOL", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN")',
        },
        amount: {
          type: 'number',
          description: 'Amount of input token (in human-readable units, e.g., 1000 for 1000 USDC)',
        },
      },
      required: ['tokenIn', 'tokenOut', 'amount'],
    },
  },
  {
    name: 'run_arbitrum_risk_sim',
    description: 'Execute a risk simulation on the Arbitrum Stylus contract. Returns a risk score (1-100) based on current market volatility and the user\'s risk tolerance. Higher scores indicate riskier strategies.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        volatilityIndex: {
          type: 'number',
          description: 'Current market volatility index (0-100). Fetch from external oracle or estimate.',
        },
        userTolerance: {
          type: 'number',
          description: 'User risk tolerance level: 1 (Low), 2 (Medium), 3 (High)',
        },
        depositAmount: {
          type: 'number',
          description: 'Total deposit amount in USDC',
        },
      },
      required: ['volatilityIndex', 'userTolerance', 'depositAmount'],
    },
  },
  {
    name: 'push_farcaster_notification',
    description: 'Send a notification or status update to a user via their Farcaster Frame on Base. Used for reporting trade execution results, risk rejections, or portfolio updates.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        userId: {
          type: 'string',
          description: 'Farcaster FID of the target user',
        },
        message: {
          type: 'string',
          description: 'Notification message text (max 320 characters)',
        },
        intentId: {
          type: 'string',
          description: 'Reference to the related intent ID for context linking',
        },
      },
      required: ['userId', 'message'],
    },
  },
];

// ── Tool Handlers ────────────────────────────────────────────

async function handleReadSolanaLiquidity(args: {
  tokenIn: string;
  tokenOut: string;
  amount: number;
}): Promise<string> {
  log.info({ ...args }, 'Fetching Solana liquidity data');

  try {
    const jupiterUrl = aetherisConfig.agent.execution.jupiterApiUrl;
    
    // Token mint resolution (common symbols → mints)
    const WELL_KNOWN_MINTS: Record<string, string> = {
      'SOL': 'So11111111111111111111111111111111111111112',
      'USDC': 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      'USDT': 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
      'JUP': 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      'BONK': 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    };

    const inputMint = WELL_KNOWN_MINTS[args.tokenIn.toUpperCase()] ?? args.tokenIn;
    const outputMint = WELL_KNOWN_MINTS[args.tokenOut.toUpperCase()] ?? args.tokenOut;

    // Convert to smallest units (assuming 6 decimals for USDC)
    const amountLamports = Math.floor(args.amount * 1_000_000);

    const quoteUrl = `${jupiterUrl}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountLamports}&slippageBps=50`;
    
    const response = await fetch(quoteUrl);
    
    if (!response.ok) {
      throw new Error(`Jupiter API returned ${response.status}: ${response.statusText}`);
    }

    const quote = await response.json() as {
      outAmount?: string;
      priceImpactPct?: string;
      routePlan?: { swapInfo: { label: string } }[];
      slippageBps?: number;
    };

    return JSON.stringify({
      success: true,
      data: {
        inputToken: args.tokenIn,
        outputToken: args.tokenOut,
        inputAmount: args.amount,
        outputAmount: quote.outAmount ? Number(quote.outAmount) / 1_000_000_000 : 0, // assuming 9 decimals for SOL
        priceImpactPct: quote.priceImpactPct ?? 'unknown',
        routePlan: quote.routePlan?.map((r) => r.swapInfo?.label) ?? [],
        slippageBps: quote.slippageBps ?? 50,
      },
    }, null, 2);

  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    log.error({ error: errMsg }, 'Failed to fetch Solana liquidity');
    return JSON.stringify({ success: false, error: errMsg });
  }
}

async function handleRunArbitrumRiskSim(args: {
  volatilityIndex: number;
  userTolerance: number;
  depositAmount: number;
}): Promise<string> {
  log.info({ ...args }, 'Running Arbitrum risk simulation');

  try {
    // Local risk calculation (mirrors the Stylus contract logic)
    // In production, this calls the on-chain Stylus contract
    const { volatilityIndex, userTolerance, depositAmount } = args;

    // Risk weight calculation (matching lib.rs algorithm)
    const toleranceMultiplier = [0, 30, 60, 100][userTolerance] ?? 60;
    const volatilityWeight = Math.min(volatilityIndex, 100);
    
    // Weighted risk score: higher volatility + lower tolerance = higher risk
    const rawRiskScore = Math.floor(
      (volatilityWeight * (100 - toleranceMultiplier)) / 100
    );
    
    const riskScore = Math.max(1, Math.min(100, rawRiskScore));
    const approved = riskScore <= aetherisConfig.agent.riskEngine.volatilityThreshold;

    // Suggest slippage based on risk
    let suggestedSlippageBps = aetherisConfig.agent.riskEngine.defaultSlippageBps;
    if (riskScore > 60) suggestedSlippageBps = 100;   // 1%
    if (riskScore > 80) suggestedSlippageBps = 200;   // 2%

    // Size recommendation
    const maxAllocationPct = approved
      ? Math.max(10, 100 - riskScore)
      : 0;

    return JSON.stringify({
      success: true,
      data: {
        riskScore,
        approved,
        volatilityIndex,
        userTolerance,
        depositAmount,
        suggestedSlippageBps,
        maxAllocationPct,
        reasoning: approved
          ? `Risk score ${riskScore}/100 is within the acceptable threshold (≤${aetherisConfig.agent.riskEngine.volatilityThreshold}). Proceeding with execution.`
          : `Risk score ${riskScore}/100 exceeds the threshold (${aetherisConfig.agent.riskEngine.volatilityThreshold}). Execution blocked — consider reducing position size or waiting for lower volatility.`,
      },
    }, null, 2);

  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    log.error({ error: errMsg }, 'Risk simulation failed');
    return JSON.stringify({ success: false, error: errMsg });
  }
}

async function handlePushFarcasterNotification(args: {
  userId: string;
  message: string;
  intentId?: string;
}): Promise<string> {
  log.info({ userId: args.userId, intentId: args.intentId }, 'Sending Farcaster notification');

  try {
    // In production, this sends via the Farcaster Hub API
    // For now, we log and simulate success
    const truncatedMsg = args.message.slice(0, 320);
    
    log.info({
      userId: args.userId,
      message: truncatedMsg,
      intentId: args.intentId,
    }, 'Farcaster notification dispatched');

    return JSON.stringify({
      success: true,
      data: {
        userId: args.userId,
        message: truncatedMsg,
        intentId: args.intentId,
        timestamp: new Date().toISOString(),
        delivery: 'simulated', // Will be 'delivered' in production
      },
    }, null, 2);

  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    log.error({ error: errMsg }, 'Farcaster notification failed');
    return JSON.stringify({ success: false, error: errMsg });
  }
}

// ── MCP Server Setup ─────────────────────────────────────────

export function createMCPServer(): Server {
  const server = new Server(
    {
      name: 'aetheris-core',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // Register tool listing
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS,
  }));

  // Register tool execution
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    log.info({ tool: name }, 'MCP tool invoked');

    let result: string;

    switch (name) {
      case 'read_solana_liquidity':
        result = await handleReadSolanaLiquidity(args as Parameters<typeof handleReadSolanaLiquidity>[0]);
        break;
      case 'run_arbitrum_risk_sim':
        result = await handleRunArbitrumRiskSim(args as Parameters<typeof handleRunArbitrumRiskSim>[0]);
        break;
      case 'push_farcaster_notification':
        result = await handlePushFarcasterNotification(args as Parameters<typeof handlePushFarcasterNotification>[0]);
        break;
      default:
        result = JSON.stringify({ success: false, error: `Unknown tool: ${name}` });
    }

    return {
      content: [{ type: 'text', text: result }],
    };
  });

  return server;
}

/**
 * Start the MCP server on stdio transport (for LLM integration).
 */
export async function startMCPServer(): Promise<void> {
  const server = createMCPServer();
  const transport = new StdioServerTransport();
  
  log.info('Starting MCP server on stdio transport');
  await server.connect(transport);
  log.info('MCP server connected');
}
