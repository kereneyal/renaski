import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beginGmailOAuth, GMAIL_READONLY_SCOPE } from './gmail-oauth';
import { readGmailForReview, type GmailFetch } from './gmail-read';
import type { GmailScanConfig } from './gmail-config';

/*
 * The Gmail read-only safety net (ADR 1029 is doc-only; this guards the code
 * that already exists). Spec §2/§8: Renaski never acts on a mailbox. These
 * tests fail the build the moment src/mail could send, modify, label, trash,
 * delete, archive or mark a message read/unread — all of which Gmail performs
 * through a write scope or a mutating messages endpoint. They need no network,
 * no credential and no Google call: the OAuth URL is built in memory and the
 * read is driven through an injected fetcher.
 */

const HERE = __dirname;

const config: GmailScanConfig = { clientId: 'public-desktop-client', query: 'from:jobs@example.com', maxMessages: 10, dailyEnabled: false, manualScanOkAt: null };

// ---------------------------------------------------------------------------
// 1. OAuth asks for the read-only scope, and nothing else.
// ---------------------------------------------------------------------------

test('the only Gmail OAuth scope is gmail.readonly', () => {
  assert.equal(GMAIL_READONLY_SCOPE, 'https://www.googleapis.com/auth/gmail.readonly');
  assert.doesNotMatch(GMAIL_READONLY_SCOPE, /gmail\.(modify|send|labels|insert|compose|settings)|mail\.google\.com/);
});

test('the authorization URL requests exactly the read-only scope', () => {
  const { authorizationUrl } = beginGmailOAuth('desktop-client', 'desktop-secret', 'http://127.0.0.1:4848/settings/gmail/callback');
  const url = new URL(authorizationUrl);
  const scope = url.searchParams.get('scope');
  // Google takes several scopes space-separated; there must be one, and it must be read-only.
  assert.equal(scope, GMAIL_READONLY_SCOPE);
  assert.deepEqual(scope!.split(' '), [GMAIL_READONLY_SCOPE]);
  // The client secret never rides in the browser-facing URL.
  assert.doesNotMatch(authorizationUrl, /desktop-secret/);
});

// ---------------------------------------------------------------------------
// 2. The one read path issues only GET requests to the read endpoints.
// ---------------------------------------------------------------------------

const RAW_EMAIL = Buffer.from('From: recruiter@example.com\r\nSubject: Update on your application\r\n\r\nThank you for applying.\r\n').toString('base64url');

test('readGmailForReview makes only GET calls to the read endpoints', async () => {
  const calls: { url: string; method: string | undefined }[] = [];
  const fetcher: GmailFetch = async (url, init) => {
    calls.push({ url, method: init.method });
    if (url.includes('/messages?') || url.endsWith('/messages')) {
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'm1' }] }) };
    }
    return { ok: true, status: 200, json: async () => ({ raw: RAW_EMAIL }) };
  };

  const items = await readGmailForReview('access-token', config, 'from:jobs@example.com', fetcher);
  assert.equal(items.length, 1);
  assert.ok(calls.length >= 1);
  for (const call of calls) {
    // No method set is a GET; anything else would be a mutation verb.
    assert.ok(call.method === undefined || call.method.toUpperCase() === 'GET', `unexpected method ${call.method} on ${call.url}`);
    assert.doesNotMatch(call.url, /\/(send|modify|trash|untrash|batchModify|batchDelete)\b/);
    assert.match(call.url, /gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages/);
  }
});

// ---------------------------------------------------------------------------
// 3. Static guard: no file under src/mail may wire a mailbox-mutating capability.
//    Comments and string bodies that merely describe read-only behaviour do not
//    trip it — the guard keys on real write scopes and mutating API surface,
//    which survive comment-stripping and are never ordinary prose.
// ---------------------------------------------------------------------------

/** Strip // and block comments without cutting inside a string (URLs carry //). */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  let quote = '';
  while (i < n) {
    const c = src[i]!;
    const next = src[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') { out += next ?? ''; i += 2; continue; }
      if (c === quote) quote = '';
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i += 1; continue; }
    if (c === '/' && next === '/') { while (i < n && src[i] !== '\n') i += 1; continue; }
    if (c === '/' && next === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1; i += 2; continue; }
    out += c;
    i += 1;
  }
  return out;
}

// A Gmail write scope is never needed for reading; its presence is the capability itself.
const WRITE_SCOPES = /auth\/gmail\.(modify|send|labels|insert|compose|settings[\w.]*)|https?:\/\/mail\.google\.com\//;
// Mutating messages endpoints (archive and mark-read/unread are done via modify / batchModify).
const MUTATING_ENDPOINT = /(messages|threads)(\/[^\s'"`]*)?\/(send|modify|trash|untrash|batchModify|batchDelete|insert|import)\b|\/messages\/send\b/;
const WRITE_METHOD = /\bmethod\s*:\s*['"`](POST|PUT|PATCH|DELETE)['"`]/i;
const GMAIL_API_HOST = /gmail\.googleapis\.com/;

test('no src/mail file wires a Gmail write capability (send / modify / label / trash / delete / archive / mark-read)', () => {
  const files = readdirSync(HERE).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  assert.ok(files.includes('gmail-read.ts') && files.includes('gmail-oauth.ts'), 'the Gmail modules must be in scope of this guard');
  const offences: string[] = [];
  for (const file of files) {
    const code = stripComments(readFileSync(join(HERE, file), 'utf8'));
    if (WRITE_SCOPES.test(code)) offences.push(`${file}: declares a Gmail write OAuth scope`);
    if (MUTATING_ENDPOINT.test(code)) offences.push(`${file}: references a mutating Gmail messages/threads endpoint`);
    // A write HTTP verb only matters where the Gmail mailbox API is the target.
    if (GMAIL_API_HOST.test(code) && WRITE_METHOD.test(code)) offences.push(`${file}: issues a write HTTP method against the Gmail API`);
  }
  assert.deepEqual(offences, [], `Gmail mailbox mutation is forbidden (spec §2/§8):\n${offences.join('\n')}`);
});

// The guard must have teeth (catch real mutations) without flagging the
// read-only code and the prose that describes it. If these drift, the guard
// above is either blind or noisy.
test('the guard patterns catch mutations and leave read-only code and prose alone', () => {
  const mutations = [
    "'https://www.googleapis.com/auth/gmail.modify'",
    "'https://www.googleapis.com/auth/gmail.send'",
    "'https://www.googleapis.com/auth/gmail.labels'",
    "'https://mail.google.com/'",
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/abc123/modify',
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/abc123/trash',
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/batchModify',
  ];
  for (const bad of mutations) {
    assert.ok(WRITE_SCOPES.test(bad) || MUTATING_ENDPOINT.test(bad), `guard missed a mutation: ${bad}`);
  }
  for (const method of ["method: 'POST'", 'method: "DELETE"', 'method: `PATCH`']) {
    assert.match(method, WRITE_METHOD);
  }

  const innocuous = [
    '// This connection cannot send, label, or delete messages.',
    'const scope = "https://www.googleapis.com/auth/gmail.readonly";',
    'https://gmail.googleapis.com/gmail/v1/users/me/messages?q=from:jobs',
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/abc123?format=raw',
    "const note = 'Gmail is read-only; it never archives or marks mail read.';",
    "headers: { authorization: `Bearer ${accessToken}` }",
  ];
  for (const ok of innocuous) {
    assert.ok(!WRITE_SCOPES.test(ok) && !MUTATING_ENDPOINT.test(ok) && !WRITE_METHOD.test(ok), `false positive: ${ok}`);
  }

  // The comment-stripper must keep string bodies (a scope URL carries //),
  // or the guard would go blind to a scope hidden in a string.
  assert.match(stripComments("const s = 'https://www.googleapis.com/auth/gmail.modify';"), /gmail\.modify/);
  assert.doesNotMatch(stripComments('const s = 1; // https://www.googleapis.com/auth/gmail.modify'), /gmail\.modify/);
});
