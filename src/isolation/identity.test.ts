import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { disposableMarker, identityVerdict, smokeIdentityMode, systemIdentifierFromControl, type InstallFacts, type ServerFacts } from './identity';

// Negative regression tests for incident 2026-12-20 (ADR 1077): production is
// refused on what the server reports, whatever the database is called.

const TOKEN = 'run-token-0123456789abcdef';
const LIVE: InstallFacts = { dir: '/Users/o/Library/Application Support/Renaski', port: 5434, systemIdentifier: '7710383212389' };
const throwaway: ServerFacts = { loopback: true, port: 55471, dataDirectory: '/tmp/renaski-disposable-x/pgdata', systemIdentifier: '7799000000001', marker: disposableMarker(TOKEN) };
const real = (d: string) => d;
const judge = (server: Partial<ServerFacts>, mode = { kind: 'disposable' as const, token: TOKEN as string | undefined }, installs = [LIVE]) =>
  identityVerdict({ mode, server: { ...throwaway, ...server }, installs, realpath: real });
const problems = (v: ReturnType<typeof identityVerdict>) => (v.ok ? [] : v.problems).join(' | ');

describe('a disposable database is accepted only on the server\'s own answers', () => {
  it('accepts a marked database on a server of its own', () => {
    assert.deepEqual(judge({}), { ok: true, kind: 'disposable' });
  });

  it('refuses a database without the marker, whatever its name', () => {
    assert.match(problems(judge({ marker: null })), /no disposable marker/);
    assert.match(problems(judge({ marker: 'scratch' })), /no disposable marker/);
  });

  it('refuses a marker written for another run', () => {
    assert.match(problems(judge({ marker: disposableMarker('another-run-token-000000') })), /another run/);
  });

  it('refuses when the run has no token', () => {
    assert.match(problems(judge({}, { kind: 'disposable', token: undefined })), /RENASKI_DISPOSABLE_TOKEN is not set/);
  });
});

describe('the live install is refused even when it carries a valid marker (incident 2026-12-20)', () => {
  it('by the port the server listens on', () => {
    assert.match(problems(judge({ port: 5434 })), /port 5434/);
  });

  it('by the system identifier, on any port (a copy of the cluster moved, a tunnel)', () => {
    assert.match(problems(judge({ port: 6000, systemIdentifier: LIVE.systemIdentifier })), /same system identifier/);
  });

  it('by the data directory, on any port', () => {
    assert.match(problems(judge({ port: 6000, dataDirectory: `${LIVE.dir}/postgres` })), /inside the install's data folder/);
  });

  it('the built-in default port is refused with no install listed', () => {
    assert.match(problems(judge({ port: 5434 }, undefined, [])), /built-in database/);
  });

  it('a server elsewhere is refused', () => {
    assert.match(problems(judge({ loopback: false })), /not on this machine/);
  });

  it('a server that will not say where it is, is refused', () => {
    assert.match(problems(judge({ port: null, dataDirectory: null, systemIdentifier: null })), /did not report the port.*cannot be checked/);
  });
});

describe('a run on its own cluster', () => {
  const mode = { kind: 'isolated-run' as const, runRoot: '/tmp/renaski-disposable-x' };
  it('accepts the cluster inside the folder the run created', () => {
    assert.deepEqual(identityVerdict({ mode, server: { ...throwaway, marker: null }, installs: [LIVE], realpath: real }), { ok: true, kind: 'isolated-run' });
  });
  it('accepts its own cluster on the default port when no install uses it (CI\'s npm start takes 5434 when free)', () => {
    assert.deepEqual(identityVerdict({ mode, server: { ...throwaway, marker: null, port: 5434 }, installs: [], realpath: real }), { ok: true, kind: 'isolated-run' });
  });
  it('still refuses the default port when an install on this machine uses it', () => {
    assert.match(problems(identityVerdict({ mode, server: { ...throwaway, marker: null, port: 5434 }, installs: [LIVE], realpath: real })), /port 5434, the database of the install/);
  });
  it('refuses a cluster outside it', () => {
    const v = identityVerdict({ mode, server: { ...throwaway, marker: null, dataDirectory: '/var/lib/postgresql/data' }, installs: [LIVE], realpath: real });
    assert.match(problems(v), /not inside the folder this run created/);
  });
  it('refuses the live cluster even inside a run folder named like it', () => {
    const v = identityVerdict({ mode: { kind: 'isolated-run', runRoot: LIVE.dir }, server: { ...throwaway, marker: null, port: 5434, dataDirectory: `${LIVE.dir}/postgres` }, installs: [LIVE], realpath: real });
    assert.equal(v.ok, false);
  });
});

describe('which proof a smoke run gives', () => {
  it('a token means the marker', () => {
    assert.deepEqual(smokeIdentityMode({ RENASKI_DISPOSABLE_TOKEN: TOKEN, APPLYPACK_ISOLATED_RUN: '/tmp/x' }), { kind: 'disposable', token: TOKEN });
  });
  it('a run folder without a token means its own cluster', () => {
    assert.deepEqual(smokeIdentityMode({ APPLYPACK_ISOLATED_RUN: '/tmp/x' }), { kind: 'isolated-run', runRoot: '/tmp/x' });
  });
  it('neither means the disposable check, which refuses', () => {
    assert.deepEqual(smokeIdentityMode({}), { kind: 'disposable', token: undefined });
  });
});

describe('the system identifier from pg_control', () => {
  it('reads the first eight bytes, little-endian', () => {
    const b = new Uint8Array(16);
    new DataView(b.buffer).setBigUint64(0, 7710383212389015632n, true);
    assert.equal(systemIdentifierFromControl(b), '7710383212389015632');
  });
  it('a short or empty file says nothing', () => {
    assert.equal(systemIdentifierFromControl(new Uint8Array(4)), null);
    assert.equal(systemIdentifierFromControl(new Uint8Array(8)), null);
  });
});

describe('the marker', () => {
  it('refuses a token that is too short to be a run\'s', () => {
    assert.throws(() => disposableMarker('short'));
  });
});
