import { assertDisposableDatabase } from '../scripts/smoke-guard';
import { installPorts } from '../scripts/install-facts';
import { DISPOSABLE_TOKEN_ENV } from './identity';
import { assertDisposableIdentity } from './probe';

/*
 * The one gate every `*.db.test.ts` passes before it loads the database
 * client (ADR 1077). The URL's shape and the install ports first
 * (smoke-guard.ts), then the server's own answers: the run's marker on the
 * database, and a destination that is no install's (identity.ts). Run them
 * through `npm run test:disposable -- run -- npm test`, which makes the
 * database and sets every variable.
 */
export async function assertDisposableTestDatabase(url: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  assertDisposableDatabase({ explicitUrl: url, usesBuiltIn: false, disposableFlag: env.SMOKE_DISPOSABLE_DATABASE, installPorts: installPorts(env) });
  await assertDisposableIdentity(url!, { kind: 'disposable', token: env[DISPOSABLE_TOKEN_ENV] }, env);
  return url!;
}

/** Inside `test:disposable run`, the run's own database; a suite's own variable still wins. */
export function disposableRunUrl(own: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (own && own.trim()) return own;
  return env[DISPOSABLE_TOKEN_ENV] ? env.DATABASE_URL : undefined;
}
