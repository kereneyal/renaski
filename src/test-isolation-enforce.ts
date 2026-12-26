// The test bootstrap's work (src/test-isolation-bootstrap.mjs), on the main thread.
import { createHash } from 'node:crypto';
import { DISPOSABLE_TOKEN_ENV } from './isolation/identity';
import { installNetworkGuard } from './isolation/network-guard';
import { verifyDatabaseIdentitySync } from './isolation/probe';
import { enforceTestIsolation, failIsolation, NO_TEST_DATABASE_URL } from './test-isolation';

// No test reaches a service outside this machine: mail, chats, AI vendors, telemetry, job boards (ADR 1077).
// First, so no module loaded after it keeps a reference that walks past it.
installNetworkGuard();

enforceTestIsolation();

/*
 * A test process that was given a database may use it only when the server
 * itself shows it is a disposable one (ADR 1077): the marker this run's
 * token names, and a port, data directory and system identifier that are no
 * install's. A name, a flag or an environment variable proves nothing
 * (incident 2026-12-20). The runner's own process asks once and hands the
 * answer to the test processes it starts, bound to the URL and the token.
 */
const VERIFIED_ENV = 'RENASKI_DISPOSABLE_VERIFIED';
const url = process.env.DATABASE_URL?.trim();
if (url && url !== NO_TEST_DATABASE_URL) {
  const token = process.env[DISPOSABLE_TOKEN_ENV];
  const proof = createHash('sha256').update(`${url}\n${token ?? ''}`).digest('hex');
  if (process.env[VERIFIED_ENV] !== proof) {
    const verdict = verifyDatabaseIdentitySync(url, { kind: 'disposable', token });
    // Nothing listens there (a test that declares a database it never opens, such as 127.0.0.1:1): nothing can
    // be written to it either, so the test may start, and every test process it starts asks again. Anything
    // that answers, a refused password included, must prove itself.
    if (!verdict.ok && verdict.unreachable !== true) failIsolation(`the test database is not a proven disposable one: ${verdict.problems.join('; ')}`);
    if (verdict.ok) process.env[VERIFIED_ENV] = proof;
  }
}
