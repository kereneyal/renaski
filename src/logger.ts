import pino from 'pino';
import { build as prettyStream } from 'pino-pretty';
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

/** How log lines are written: JSON in production (Docker), readable lines for a person at a terminal. */
export type LogOutput = 'json' | 'pretty-worker' | 'pretty-inline';

/**
 * Under the test runner the readable lines are written on the test's own thread, never through
 * pino's worker transport. A test file is a child process the runner waits on, and a line still on
 * its way through the worker when the last test ends could hold that process open for ever: CI run
 * #1354 sat 22 minutes after `gmail-import-beat.test.ts` had passed every test, and locally 32 of
 * 72 parallel runs of that file never exited while 0 of 72 did with the transport out of the way.
 */
export function logOutput(nodeEnv: string, underTestRunner: boolean): LogOutput {
  if (nodeEnv === 'production') return 'json';
  return underTestRunner ? 'pretty-inline' : 'pretty-worker';
}

const PRETTY_OPTIONS = {
  colorize: true,
  translateTime: 'HH:MM:ss.l',
  ignore: 'pid,hostname',
  singleLine: false,
};

const LOGGER_OPTIONS: pino.LoggerOptions = {
  level: config.LOG_LEVEL,
  base: undefined,
  redact: {
    paths: REDACT_PATHS.flatMap((k) => [k, `*.${k}`, `*.*.${k}`]),
    censor: '[redacted]',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
};

function makeLogger(output: LogOutput): pino.Logger {
  if (output === 'json') return pino(LOGGER_OPTIONS);
  // Synchronous: every line is out before the call returns, so nothing is left to flush at exit.
  if (output === 'pretty-inline') return pino(LOGGER_OPTIONS, prettyStream({ ...PRETTY_OPTIONS, sync: true }));
  return pino({ ...LOGGER_OPTIONS, transport: { target: 'pino-pretty', options: PRETTY_OPTIONS } });
}

export const logger = makeLogger(logOutput(config.NODE_ENV, Boolean(process.env.NODE_TEST_CONTEXT)));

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
