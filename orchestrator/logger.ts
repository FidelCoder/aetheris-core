/**
 * ═══════════════════════════════════════════════════════════════
 * Aetheris Core — Logger
 * ═══════════════════════════════════════════════════════════════
 * 
 * Structured logging via Pino. All modules use child loggers
 * for component-scoped context.
 */

import pino from 'pino';
import { aetherisConfig } from '../shared/config.js';

export const logger = pino({
  level: aetherisConfig.logging.level,
  transport: aetherisConfig.logging.pretty
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:HH:MM:ss.l',
          ignore: 'pid,hostname',
        },
      }
    : undefined,
  base: {
    service: 'aetheris-core',
    env: aetherisConfig.server.env,
  },
});
