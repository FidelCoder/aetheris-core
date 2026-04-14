/**
 * ═══════════════════════════════════════════════════════════════
 * Aetheris Core — Main Orchestrator Server
 * ═══════════════════════════════════════════════════════════════
 * 
 * Central execution loop managing the full Intent Lifecycle:
 *   1. Ingestion   — Receive NL prompt from Farcaster Frame (Base)
 *   2. Translation — LLM converts to UserIntent JSON
 *   3. Validation  — Arbitrum Stylus risk scoring
 *   4. Execution   — Solana trade execution via Jupiter
 *   5. Reporting   — Results pushed back to user on Base
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { serve } from '@hono/node-server';
import { v4 as uuidv4 } from 'uuid';
import { aetherisConfig } from '../shared/config.js';
import type {
  UserIntent,
  ExecutionMandate,
  ExecutionResult,
  IntentStatus,
} from '../shared/types.js';
import { intentParser } from './intent_parser.js';
import { logger } from './logger.js';

const log = logger.child({ component: 'Server' });

// ── In-Memory State (replace with DB in production) ──────────

const activeIntents = new Map<string, UserIntent>();
const activeMandates = new Map<string, ExecutionMandate>();
const executionResults = new Map<string, ExecutionResult>();

// ── Intent Lifecycle Engine ──────────────────────────────────

async function processIntentLifecycle(intent: UserIntent): Promise<void> {
  const log_ = log.child({ intentId: intent.intentId, userId: intent.userId });

  try {
    // ── Step 1: Validation (Arbitrum Risk Engine) ──────────
    updateIntentStatus(intent.intentId, 'VALIDATING');
    log_.info('Sending intent to Arbitrum risk engine');

    const toleranceMap = { Low: 1, Medium: 2, High: 3 };
    const riskScore = calculateLocalRiskScore(
      getMarketVolatility(),
      toleranceMap[intent.riskTolerance]
    );

    const approved = riskScore <= aetherisConfig.agent.riskEngine.volatilityThreshold;

    const mandate: ExecutionMandate = {
      mandateId: uuidv4(),
      intentId: intent.intentId,
      approvedRiskScore: riskScore,
      targetChain: 'Solana',
      actions: approved ? generateActions(intent, riskScore) : [],
      createdAt: new Date().toISOString(),
      approved,
      rejectionReason: approved
        ? undefined
        : `Risk score ${riskScore} exceeds threshold ${aetherisConfig.agent.riskEngine.volatilityThreshold}`,
    };

    activeMandates.set(mandate.mandateId, mandate);

    if (!approved) {
      updateIntentStatus(intent.intentId, 'REJECTED');
      log_.warn({ riskScore }, 'Intent rejected by risk engine');
      return;
    }

    updateIntentStatus(intent.intentId, 'VALIDATED');
    log_.info({ riskScore, mandateId: mandate.mandateId }, 'Intent approved by risk engine');

    // ── Step 2: Execution (Solana) ────────────────────────
    updateIntentStatus(intent.intentId, 'EXECUTING');
    log_.info('Routing execution mandate to Solana');

    // Simulate execution (in production, calls jupiter_router.ts)
    const result: ExecutionResult = {
      mandateId: mandate.mandateId,
      intentId: intent.intentId,
      success: true,
      transactions: mandate.actions.map((_, idx) => ({
        actionIndex: idx,
        signature: `sim_${uuidv4().slice(0, 8)}`,
        status: 'confirmed' as const,
      })),
      totalFeesSol: 0.000005 * mandate.actions.length,
      completedAt: new Date().toISOString(),
    };

    executionResults.set(result.mandateId, result);
    updateIntentStatus(intent.intentId, 'EXECUTED');

    // ── Step 3: Reporting (Back to Base) ──────────────────
    updateIntentStatus(intent.intentId, 'REPORTING');
    log_.info('Pushing execution results to Farcaster');

    // In production, calls push_farcaster_notification
    updateIntentStatus(intent.intentId, 'COMPLETED');
    log_.info({ result }, '✅ Intent lifecycle completed successfully');

  } catch (err) {
    updateIntentStatus(intent.intentId, 'FAILED');
    log_.error({ error: err instanceof Error ? err.message : String(err) }, '❌ Intent lifecycle failed');
  }
}

function updateIntentStatus(intentId: string, status: IntentStatus): void {
  const intent = activeIntents.get(intentId);
  if (intent) {
    intent.status = status;
    log.debug({ intentId, status }, 'Intent status updated');
  }
}

function calculateLocalRiskScore(volatilityIndex: number, userTolerance: number): number {
  const toleranceMultiplier = [0, 30, 60, 100][userTolerance] ?? 60;
  const rawScore = Math.floor((Math.min(volatilityIndex, 100) * (100 - toleranceMultiplier)) / 100);
  return Math.max(1, Math.min(100, rawScore));
}

function getMarketVolatility(): number {
  // Simulated volatility — in production, fetched from oracle/data feed
  return Math.floor(Math.random() * 40) + 20; // 20-60 range
}

function generateActions(intent: UserIntent, riskScore: number) {
  const actions = [];
  const slippage = riskScore > 60 ? 100 : aetherisConfig.agent.riskEngine.defaultSlippageBps;

  // Primary action: USDC → SOL swap
  actions.push({
    protocol: 'Jupiter' as const,
    actionType: 'SWAP' as const,
    tokenIn: 'USDC',
    tokenOut: 'SOL',
    allocationPct: intent.riskTolerance === 'High' ? 70 : intent.riskTolerance === 'Medium' ? 50 : 30,
    slippageBps: slippage,
  });

  // If high risk, add a second action for LP
  if (intent.riskTolerance !== 'Low') {
    actions.push({
      protocol: 'Meteora' as const,
      actionType: 'PROVIDE_LIQUIDITY' as const,
      tokenIn: 'USDC',
      tokenOut: 'SOL',
      allocationPct: intent.riskTolerance === 'High' ? 30 : 20,
      slippageBps: slippage,
    });
  }

  return actions;
}

// ── HTTP API ─────────────────────────────────────────────────

const app = new Hono();

// CORS for Farcaster Frame requests
app.use('*', cors());

// Health check
app.get('/', (c) => {
  return c.json({
    service: 'aetheris-core',
    version: '0.1.0',
    status: 'operational',
    architecture: 'Tri-Node (Base → Arbitrum → Solana)',
    uptime: process.uptime(),
    activeIntents: activeIntents.size,
    timestamp: new Date().toISOString(),
  });
});

app.get('/health', (c) => {
  return c.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ── Intent Submission ────────────────────────────────────────

app.post('/api/v1/intents', async (c) => {
  try {
    const body = await c.req.json() as { userId: string; prompt: string };
    const { userId, prompt } = body;

    if (!userId || !prompt) {
      return c.json({ error: 'Missing required fields: userId, prompt' }, 400);
    }

    log.info({ userId }, 'Received new intent submission');

    // Parse natural language → structured intent
    let intent: UserIntent;
    try {
      intent = aetherisConfig.secrets.openaiApiKey
        ? await intentParser.parse(userId, prompt)
        : intentParser.parseDeterministic(userId, prompt);
    } catch {
      // Fallback to deterministic if LLM fails
      intent = intentParser.parseDeterministic(userId, prompt);
    }

    intent.status = 'INGESTED';
    activeIntents.set(intent.intentId, intent);

    // Process lifecycle asynchronously
    processIntentLifecycle(intent).catch((err) => {
      log.error({ error: err, intentId: intent.intentId }, 'Background lifecycle processing failed');
    });

    return c.json({
      success: true,
      intentId: intent.intentId,
      status: intent.status,
      parsed: {
        depositAmount: intent.depositAmount,
        riskTolerance: intent.riskTolerance,
        sourceChain: intent.sourceChain,
      },
    }, 201);

  } catch (err) {
    log.error({ error: err instanceof Error ? err.message : String(err) }, 'Intent submission failed');
    return c.json({ error: 'Internal server error' }, 500);
  }
});

// ── Intent Status ────────────────────────────────────────────

app.get('/api/v1/intents/:intentId', (c) => {
  const intentId = c.req.param('intentId');
  const intent = activeIntents.get(intentId);

  if (!intent) {
    return c.json({ error: 'Intent not found' }, 404);
  }

  const mandate = [...activeMandates.values()].find((m) => m.intentId === intentId);
  const result = mandate ? executionResults.get(mandate.mandateId) : undefined;

  return c.json({
    intent,
    mandate: mandate ?? null,
    result: result ?? null,
  });
});

// ── List All Intents ─────────────────────────────────────────

app.get('/api/v1/intents', (c) => {
  const intents = [...activeIntents.values()]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return c.json({
    total: intents.length,
    intents,
  });
});

// ── Mandate Details ──────────────────────────────────────────

app.get('/api/v1/mandates/:mandateId', (c) => {
  const mandateId = c.req.param('mandateId');
  const mandate = activeMandates.get(mandateId);

  if (!mandate) {
    return c.json({ error: 'Mandate not found' }, 404);
  }

  return c.json({ mandate });
});

// ── Start Server ─────────────────────────────────────────────

const port = aetherisConfig.server.port;

log.info('═══════════════════════════════════════════════════════');
log.info('  🌀 Aetheris Core — Autonomous Cross-Chain AI Agent');
log.info('═══════════════════════════════════════════════════════');
log.info(`  Network: ${aetherisConfig.agent.useTestnet ? 'TESTNET' : '⚠️  MAINNET'}`);
log.info(`  LLM:     ${aetherisConfig.llm.provider}/${aetherisConfig.llm.model}`);
log.info(`  Port:    ${port}`);
log.info('═══════════════════════════════════════════════════════');

serve({
  fetch: app.fetch,
  port,
}, (info) => {
  log.info(`Server listening on http://localhost:${info.port}`);
});

export { app };
