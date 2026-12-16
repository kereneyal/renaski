import assert from 'node:assert/strict';
import test from 'node:test';
import { UnauthorizedError } from '@modelcontextprotocol/client';
import { SecretStoreError } from '../secrets/store';
import { assertSpeakAppToolNames, authorizationStartFailure, SpeakAppError } from './client';

test('required read tools are accepted while additional server tools are ignored', () => {
  assert.doesNotThrow(() => assertSpeakAppToolNames(['list_recordings', 'get_recording']));
  assert.throws(() => assertSpeakAppToolNames(['list_recordings']), /get_recording/);
  assert.doesNotThrow(() => assertSpeakAppToolNames(['list_recordings', 'get_recording', 'list_workspaces']));
  assert.doesNotThrow(() => assertSpeakAppToolNames(['list_recordings', 'get_recording', 'delete_recording']));
});

test('a failed authorization start names its cause and what to do', () => {
  const storage = authorizationStartFailure(new SecretStoreError('keychain: write failed (exit 1)'));
  assert.equal(storage.code, 'storage');
  assert.match(storage.message, /secret store/);
  assert.equal(authorizationStartFailure(new TypeError('fetch failed')).code, 'network');
  assert.match(authorizationStartFailure(new TypeError('fetch failed')).message, /auth\.speakapp\.com/);
  assert.equal(authorizationStartFailure(new UnauthorizedError('x')).code, 'auth');
  const oauth = authorizationStartFailure(new Error('Dynamic client registration failed: {"error":"bad","token":"secret-123"}'));
  assert.equal(oauth.code, 'oauth');
  assert.ok(!oauth.message.includes('secret-123'), 'a server reply never reaches the flash');
  const own = new SpeakAppError('own', 'schema');
  assert.equal(authorizationStartFailure(own), own);
});
