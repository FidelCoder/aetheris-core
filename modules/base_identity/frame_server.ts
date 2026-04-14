/**
 * ═══════════════════════════════════════════════════════════════
 * Aetheris Core — Base Identity: Farcaster Frame Server
 * ═══════════════════════════════════════════════════════════════
 * 
 * Node 1 of the Tri-Node Architecture.
 * Handles user interaction via Farcaster Frames:
 *   • Frame metadata generation (Open Graph + FC schema)
 *   • Intent submission endpoints
 *   • Frame action handlers (button clicks, text input)
 */

import { Hono } from 'hono';
import { aetherisConfig } from '../../shared/config.js';
import { logger } from '../../orchestrator/logger.js';

const log = logger.child({ component: 'FrameServer', chain: 'Base' });

export const frameRouter = new Hono();

// ── Frame Metadata ───────────────────────────────────────────

const FRAME_BASE_URL = aetherisConfig.farcaster.frameBaseUrl;

/**
 * Generate Farcaster Frame HTML with proper Open Graph + Frame tags.
 */
function generateFrameHtml(options: {
  title: string;
  imageUrl: string;
  postUrl: string;
  buttons?: { label: string; action?: 'post' | 'link'; target?: string }[];
  inputText?: string;
}): string {
  const { title, imageUrl, postUrl, buttons = [], inputText } = options;

  const buttonTags = buttons.map((btn, i) => {
    const idx = i + 1;
    let tags = `<meta property="fc:frame:button:${idx}" content="${btn.label}" />`;
    if (btn.action) {
      tags += `\n    <meta property="fc:frame:button:${idx}:action" content="${btn.action}" />`;
    }
    if (btn.target) {
      tags += `\n    <meta property="fc:frame:button:${idx}:target" content="${btn.target}" />`;
    }
    return tags;
  }).join('\n    ');

  const inputTag = inputText
    ? `<meta property="fc:frame:input:text" content="${inputText}" />`
    : '';

  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta property="og:title" content="${title}" />
    <meta property="og:image" content="${imageUrl}" />
    <meta property="fc:frame" content="vNext" />
    <meta property="fc:frame:image" content="${imageUrl}" />
    <meta property="fc:frame:post_url" content="${postUrl}" />
    ${inputTag}
    ${buttonTags}
  </head>
  <body>
    <h1>${title}</h1>
  </body>
</html>`;
}

// ── Routes ───────────────────────────────────────────────────

/**
 * GET / — Landing frame (what users see in their Farcaster feed)
 */
frameRouter.get('/frame', (c) => {
  log.info('Serving landing frame');

  const html = generateFrameHtml({
    title: 'Aetheris — Cross-Chain AI Agent',
    imageUrl: `${FRAME_BASE_URL}/api/frame/image/landing`,
    postUrl: `${FRAME_BASE_URL}/api/frame/action/start`,
    buttons: [
      { label: '🚀 Start Trading', action: 'post' },
      { label: '📊 View Portfolio', action: 'post' },
      { label: '📖 How It Works', action: 'link', target: 'https://docs.aetheris.xyz' },
    ],
  });

  return c.html(html);
});

/**
 * POST /action/start — User taps "Start Trading" → show input frame
 */
frameRouter.post('/frame/action/start', async (c) => {
  log.info('User initiated trading flow');

  const html = generateFrameHtml({
    title: 'Enter Your Trading Intent',
    imageUrl: `${FRAME_BASE_URL}/api/frame/image/input`,
    postUrl: `${FRAME_BASE_URL}/api/frame/action/submit`,
    inputText: 'e.g., "Allocate $500 to low-risk yield, but snipe SOL dips"',
    buttons: [
      { label: '✨ Execute Intent', action: 'post' },
      { label: '← Back', action: 'post' },
    ],
  });

  return c.html(html);
});

/**
 * POST /action/submit — User submits their natural language intent
 */
frameRouter.post('/frame/action/submit', async (c) => {
  try {
    const body = await c.req.json() as {
      untrustedData?: {
        fid?: number;
        inputText?: string;
        buttonIndex?: number;
      };
    };

    const fid = body.untrustedData?.fid;
    const inputText = body.untrustedData?.inputText;
    const buttonIndex = body.untrustedData?.buttonIndex;

    // "Back" button
    if (buttonIndex === 2) {
      return c.redirect('/frame');
    }

    if (!fid || !inputText) {
      log.warn('Missing FID or input text in frame submission');
      const html = generateFrameHtml({
        title: '⚠️ Please enter an intent',
        imageUrl: `${FRAME_BASE_URL}/api/frame/image/error`,
        postUrl: `${FRAME_BASE_URL}/api/frame/action/start`,
        buttons: [{ label: '🔄 Try Again', action: 'post' }],
      });
      return c.html(html);
    }

    log.info({ fid, inputText }, 'Frame intent submitted');

    // Forward to orchestrator API
    const orchestratorUrl = `http://localhost:${aetherisConfig.server.port}`;
    const response = await fetch(`${orchestratorUrl}/api/v1/intents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: String(fid), prompt: inputText }),
    });

    const result = await response.json() as { intentId?: string; parsed?: { depositAmount: number; riskTolerance: string } };

    // Show confirmation frame
    const html = generateFrameHtml({
      title: `✅ Intent Received — Processing...`,
      imageUrl: `${FRAME_BASE_URL}/api/frame/image/processing?intentId=${result.intentId}`,
      postUrl: `${FRAME_BASE_URL}/api/frame/action/status`,
      buttons: [
        { label: '🔄 Check Status', action: 'post' },
        { label: '📊 View Details', action: 'link', target: `${FRAME_BASE_URL}/intent/${result.intentId}` },
      ],
    });

    return c.html(html);

  } catch (err) {
    log.error({ error: err instanceof Error ? err.message : String(err) }, 'Frame submission error');
    const html = generateFrameHtml({
      title: '❌ Something went wrong',
      imageUrl: `${FRAME_BASE_URL}/api/frame/image/error`,
      postUrl: `${FRAME_BASE_URL}/api/frame/action/start`,
      buttons: [{ label: '🔄 Try Again', action: 'post' }],
    });
    return c.html(html);
  }
});

/**
 * Dynamic frame images (placeholder — in production, use Satori/Vercel OG)
 */
frameRouter.get('/frame/image/:type', (c) => {
  const type = c.req.param('type');
  // In production, generate dynamic OG images with Satori
  // For now, return a placeholder SVG
  const colors: Record<string, string> = {
    landing: '#6366f1',
    input: '#8b5cf6',
    processing: '#f59e0b',
    error: '#ef4444',
    success: '#10b981',
  };

  const color = colors[type] ?? '#6366f1';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
    <rect width="1200" height="630" fill="${color}" rx="0"/>
    <text x="600" y="280" text-anchor="middle" fill="white" font-size="64" font-family="system-ui, sans-serif" font-weight="bold">Aetheris</text>
    <text x="600" y="360" text-anchor="middle" fill="rgba(255,255,255,0.8)" font-size="28" font-family="system-ui, sans-serif">Cross-Chain AI Agent</text>
  </svg>`;

  return c.body(svg, 200, {
    'Content-Type': 'image/svg+xml',
    'Cache-Control': 'public, max-age=3600',
  });
});

export { generateFrameHtml };
