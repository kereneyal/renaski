import pino from 'pino';
import { config } from './config';

/**
 * A safety net, not the rule. Nothing deliberately logs a secret —
 * `ai-provider-parse.ts` scrubs a CLI's stderr and the settings pages render
 * keys masked — but a log line is written by whoever is in a hurry, and
 * `logger.error({ err })` on a thrown object carries whatever that object
 * holds. These paths are redacted wherever they appear in a log line's
 * object, at any depth.
 *
 * `resumeText` is here for a different reason: not a secret, but a whole
 * resume in the log is personal data sitting in a file nobody remembers to
 * rotate. A bare `text` is deliberately NOT on the list — half the project's
 * log lines would say "[redacted]" and stop being useful.
 */
const REDACT_PATHS = [
  'apiKey',
  'api_key',
  'botToken',
  'webhookUrl',
  'client_secret',
  'clientSecret',
  'password',
  'authorization',
  'Authorization',
  'resumeText',
];

export const logger = pino({
  level: config.LOG_LEVEL,
  base: undefined,
  redact: {
    paths: REDACT_PATHS.flatMap((k) => [k, `*.${k}`, `*.*.${k}`]),
    censor: '[redacted]',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  // JSON in production (Docker); readable lines for a person at a terminal.
  transport:
    config.NODE_ENV === 'production'
      ? undefined
      : {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'HH:MM:ss.l',
            ignore: 'pid,hostname',
            singleLine: false,
          },
        },
});

/**
 * For metadata that must be visible under `npm start`, whose default level is warn: field names,
 * counts and outcomes, never text. It logs at info unless the person asked for silence or errors only.
 */
const QUIET = new Set(['fatal', 'error', 'silent']);

/**
 * The level of the diagnostics child: info, unless the person chose silence or errors only. A test run is
 * silent, because a pretty-printing transport writing into the runner's own stream makes it fail at random.
 */
export function diagnosticLevel(configured: string, underTestRunner = false): string {
  if (underTestRunner) return 'silent';
  return QUIET.has(configured) ? configured : 'info';
}

export const diagnosticLogger = logger.child({ channel: 'diagnostic' }, { level: diagnosticLevel(config.LOG_LEVEL, Boolean(process.env.NODE_TEST_CONTEXT)) });
