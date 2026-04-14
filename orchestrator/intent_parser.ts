/**
 * ═══════════════════════════════════════════════════════════════
 * Aetheris Core — Intent Parser
 * ═══════════════════════════════════════════════════════════════
 * 
 * Converts natural language user input into structured UserIntent
 * JSON using an LLM (OpenAI GPT-4o). Designed for 99% accuracy
 * with strict schema validation via Zod.
 */

import OpenAI from 'openai';
import { v4 as uuidv4 } from 'uuid';
import { aetherisConfig } from '../shared/config.js';
import {
  type UserIntent,
  type RiskTolerance,
  UserIntentSchema,
} from '../shared/types.js';
import { logger } from './logger.js';

// ── System Prompt ────────────────────────────────────────────

const SYSTEM_PROMPT = `You are the Aetheris Intent Parser — a precision financial intent extraction engine.

Your ONLY job is to analyze natural language investment instructions and extract structured data.

You must return a JSON object with EXACTLY these fields:
{
  "depositAmount": <number — the USDC amount to deploy, extract from the text>,
  "riskTolerance": <"Low" | "Medium" | "High" — infer from language>,
  "customInstructions": <string — the original user text, cleaned up>
}

RISK INFERENCE RULES:
- "safe", "conservative", "low-risk", "stable", "protect" → "Low"
- "balanced", "moderate", "some risk", "growth" → "Medium"  
- "aggressive", "high-risk", "yolo", "degen", "maximize", "snipe" → "High"
- If mixed signals (e.g., "low-risk yield but snipe dips"), use the HIGHER risk level
- Default to "Medium" if ambiguous

AMOUNT EXTRACTION RULES:
- "$500", "500 USDC", "500 dollars" → 500
- "half a thousand" → 500
- "1k", "1K" → 1000
- If no amount specified, return 0

RESPOND WITH ONLY THE JSON OBJECT. No markdown, no explanation, no wrapping.`;

// ── Parser Class ─────────────────────────────────────────────

export class IntentParser {
  private client: OpenAI;
  private maxRetries: number;

  constructor() {
    this.client = new OpenAI({
      apiKey: aetherisConfig.secrets.openaiApiKey,
    });
    this.maxRetries = aetherisConfig.agent.maxRetries;
  }

  /**
   * Parse a natural language intent into a structured UserIntent.
   */
  async parse(userId: string, rawInput: string): Promise<UserIntent> {
    const log = logger.child({ component: 'IntentParser', userId });
    log.info({ rawInput }, 'Parsing natural language intent');

    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        const completion = await this.client.chat.completions.create({
          model: aetherisConfig.llm.model,
          temperature: aetherisConfig.llm.temperature,
          max_tokens: aetherisConfig.llm.maxTokens,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: rawInput },
          ],
        });

        const responseText = completion.choices[0]?.message?.content;
        if (!responseText) {
          throw new Error('Empty response from LLM');
        }

        const parsed = JSON.parse(responseText) as {
          depositAmount: number;
          riskTolerance: RiskTolerance;
          customInstructions: string;
        };

        // Construct the full UserIntent
        const intent: UserIntent = {
          intentId: uuidv4(),
          userId,
          depositAmount: parsed.depositAmount,
          sourceChain: 'Base',
          riskTolerance: parsed.riskTolerance,
          customInstructions: parsed.customInstructions || rawInput,
          createdAt: new Date().toISOString(),
          status: 'TRANSLATED',
        };

        // Validate with Zod
        const validated = UserIntentSchema.parse(intent);
        log.info({ intentId: validated.intentId, riskTolerance: validated.riskTolerance }, 'Intent parsed successfully');
        
        return validated;

      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        log.warn(
          { attempt, maxRetries: this.maxRetries, error: lastError.message },
          'Intent parsing attempt failed'
        );
      }
    }

    log.error({ error: lastError?.message }, 'All parsing attempts exhausted');
    throw new Error(`Intent parsing failed after ${this.maxRetries} attempts: ${lastError?.message}`);
  }

  /**
   * Deterministic fallback parser for when LLM is unavailable.
   * Uses regex heuristics — lower accuracy but zero external deps.
   */
  parseDeterministic(userId: string, rawInput: string): UserIntent {
    const log = logger.child({ component: 'IntentParser.deterministic', userId });
    log.info({ rawInput }, 'Using deterministic parser fallback');

    // Extract amount
    const amountMatch = rawInput.match(/\$?([\d,]+(?:\.\d{2})?)\s*(?:USDC|USD|dollars?)?/i)
      ?? rawInput.match(/(\d+)[kK]/);
    
    let depositAmount = 0;
    if (amountMatch) {
      const raw = amountMatch[1].replace(',', '');
      depositAmount = parseFloat(raw);
      if (amountMatch[0].toLowerCase().includes('k')) {
        depositAmount *= 1000;
      }
    }

    // Infer risk
    const lowerInput = rawInput.toLowerCase();
    let riskTolerance: RiskTolerance = 'Medium';
    
    const highRiskWords = ['aggressive', 'high-risk', 'yolo', 'degen', 'maximize', 'snipe', 'ape'];
    const lowRiskWords = ['safe', 'conservative', 'low-risk', 'stable', 'protect', 'preserve'];
    
    if (highRiskWords.some(w => lowerInput.includes(w))) {
      riskTolerance = 'High';
    } else if (lowRiskWords.some(w => lowerInput.includes(w))) {
      riskTolerance = 'Low';
    }

    const intent: UserIntent = {
      intentId: uuidv4(),
      userId,
      depositAmount,
      sourceChain: 'Base',
      riskTolerance,
      customInstructions: rawInput.trim(),
      createdAt: new Date().toISOString(),
      status: 'TRANSLATED',
    };

    log.info({ intentId: intent.intentId, depositAmount, riskTolerance }, 'Deterministic parse complete');
    return intent;
  }
}

export const intentParser = new IntentParser();
