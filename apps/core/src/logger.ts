import pino from 'pino';

export function createLogger(level = 'info') {
  return pino({
    level,
    base: { service: 'keigo-hub-core' },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export type AppLogger = ReturnType<typeof createLogger>;
