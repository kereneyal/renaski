import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addPullEvent,
  contextFor,
  DEFAULT_SETUP_MODEL,
  diskNeededBytes,
  downloadBytes,
  downloadPage,
  failureKind,
  installPaths,
  isSetupModel,
  NO_PROGRESS,
  parsePullLine,
  percentOf,
  pickSetupModel,
  preflight,
  ROOMY_SETUP_MODEL,
  setupState,
  stepOf,
  suitableModel,
  usableListed,
} from './setup';

const GB = 1e9;

test('the model offered follows the memory: 4b under 16 GB or unknown, 8b from 16 GB', () => {
  assert.equal(pickSetupModel(8), DEFAULT_SETUP_MODEL);
  assert.equal(pickSetupModel(15.9), 'qwen3:4b');
  assert.equal(pickSetupModel(null), 'qwen3:4b');
  assert.equal(pickSetupModel(16), ROOMY_SETUP_MODEL);
  assert.equal(pickSetupModel(64), 'qwen3:8b');
  assert.equal(contextFor(8), 16_384);
  assert.equal(contextFor(null), 16_384);
  assert.equal(contextFor(32), 32_768);
});

test('the sizes come from the catalog as ollama.com lists them', () => {
  assert.equal(downloadBytes('qwen3:4b'), 2.5 * GB);
  assert.equal(downloadBytes('qwen3:8b'), 5.2 * GB);
  assert.equal(diskNeededBytes('qwen3:4b'), 4.5 * GB);
});

test('only the fixed list is a model the card may pull', () => {
  assert.equal(isSetupModel('qwen3:4b'), true);
  assert.equal(isSetupModel('qwen3:8b'), true);
  assert.equal(isSetupModel('qwen3:4b; rm -rf /'), false);
  assert.equal(isSetupModel('llama3.1:8b'), false);
  assert.equal(isSetupModel(undefined), false);
  assert.equal(isSetupModel(['qwen3:4b']), false);
});

test('preflight: a weak Windows machine is warned, never blocked', () => {
  const p = preflight({ platform: 'win32', arch: 'x64', ramGb: 8, freeDiskBytes: 100 * GB });
  assert.equal(p.model, 'qwen3:4b');
  assert.deepEqual(p.blockers, []);
  assert.deepEqual(p.warnings, ['slow', 'smallWindow']);
});

test('preflight: too little disk blocks, an unread disk only warns, an unknown system blocks', () => {
  assert.deepEqual(preflight({ platform: 'win32', arch: 'x64', ramGb: 32, freeDiskBytes: 4 * GB }).blockers, ['disk']);
  const roomy = preflight({ platform: 'darwin', arch: 'arm64', ramGb: 32, freeDiskBytes: 7.1 * GB });
  assert.equal(roomy.model, 'qwen3:8b');
  assert.deepEqual(roomy.blockers, ['disk'], '5.2 GB plus 2 GB of headroom is more than 7.1 GB free');
  const unread = preflight({ platform: 'linux', arch: 'x64', ramGb: 16, freeDiskBytes: null });
  assert.deepEqual(unread.blockers, []);
  assert.deepEqual(unread.warnings, ['diskUnknown']);
  assert.deepEqual(preflight({ platform: 'win32', arch: 'ia32', ramGb: 16, freeDiskBytes: 100 * GB }).blockers, ['platform']);
  assert.deepEqual(preflight({ platform: 'freebsd', arch: 'x64', ramGb: 16, freeDiskBytes: 100 * GB }).blockers, ['platform']);
});

test('the card state: absent, stopped, no model, a usable one, ready', () => {
  assert.equal(setupState({ models: null, installed: false, engineModel: null }), 'absent');
  assert.equal(setupState({ models: null, installed: true, engineModel: 'qwen3:4b' }), 'stopped');
  assert.equal(setupState({ models: [], installed: true, engineModel: null }), 'noModel');
  assert.equal(setupState({ models: ['nomic-embed-text:latest', 'mistral:latest'], installed: true, engineModel: null }), 'noModel');
  assert.equal(setupState({ models: ['gemma3:4b'], installed: true, engineModel: null }), 'hasModel');
  assert.equal(setupState({ models: ['qwen3:4b'], installed: true, engineModel: 'qwen3:4b' }), 'ready');
  // The engine is set to a model Ollama no longer has: not ready.
  assert.equal(setupState({ models: ['gemma3:4b'], installed: true, engineModel: 'qwen3:8b' }), 'hasModel');
});

test('a usable model already pulled is one the catalog knows', () => {
  assert.equal(suitableModel(['mistral:latest', 'gemma3:4b']), 'gemma3:4b');
  assert.equal(suitableModel(['qwen3:8b', 'qwen3:4b']), 'qwen3:4b');
  assert.equal(suitableModel(['mistral:latest']), null);
  assert.equal(suitableModel(['qwen3:4b', 'qwen3:8b'], 'qwen3:8b'), 'qwen3:8b', 'the model this machine is offered comes first');
  assert.equal(suitableModel(['qwen3:4b'], 'qwen3:8b'), 'qwen3:4b');
});

test('use-what-is-here takes any pulled model the catalog knows, nothing else', () => {
  assert.equal(usableListed(['qwen3:8b', 'qwen3:4b'], 'qwen3:4b'), true);
  assert.equal(usableListed(['qwen3:8b'], 'qwen3:4b'), false);
  assert.equal(usableListed(['mistral:latest'], 'mistral:latest'), false);
  assert.equal(usableListed(['qwen3:8b'], ['qwen3:8b']), false);
});

test('the download page is the official one for this system', () => {
  assert.equal(downloadPage('win32'), 'https://ollama.com/download/windows');
  assert.equal(downloadPage('darwin'), 'https://ollama.com/download/mac');
  assert.equal(downloadPage('linux'), 'https://ollama.com/download/linux');
  assert.equal(downloadPage('aix'), 'https://ollama.com/download');
});

test('where an installed Ollama sits, per system', () => {
  assert.deepEqual(installPaths('win32', { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }), ['C:\\Users\\a\\AppData\\Local\\Programs\\Ollama\\ollama.exe']);
  assert.deepEqual(installPaths('win32', {}), []);
  assert.deepEqual(installPaths('darwin', { HOME: '/Users/a' }), ['/Applications/Ollama.app', '/Users/a/Applications/Ollama.app']);
});

test('the pull stream: each line, an error line, and lines that are not its objects', () => {
  assert.deepEqual(parsePullLine('{"status":"pulling manifest"}'), { status: 'pulling manifest' });
  assert.deepEqual(parsePullLine('{"status":"pulling abc","digest":"sha256:abc","total":100,"completed":40}'), {
    status: 'pulling abc',
    digest: 'sha256:abc',
    total: 100,
    completed: 40,
  });
  assert.deepEqual(parsePullLine('{"error":"no space left on device"}'), { status: 'error', error: 'no space left on device' });
  assert.equal(parsePullLine(''), null);
  assert.equal(parsePullLine('not json'), null);
  assert.equal(parsePullLine('[1,2]'), null);
  assert.deepEqual(parsePullLine('{"status":"x","total":-5,"completed":"7"}'), { status: 'x' });
});

test('progress adds every layer, never goes back, and reads as steps', () => {
  let p = addPullEvent(NO_PROGRESS, { status: 'pulling manifest' });
  assert.equal(p.step, 'preparing');
  assert.equal(percentOf(p), null);
  p = addPullEvent(p, { status: 'pulling a', digest: 'a', total: 300, completed: 150 });
  p = addPullEvent(p, { status: 'pulling b', digest: 'b', total: 100, completed: 0 });
  assert.equal(p.step, 'downloading');
  assert.equal(percentOf(p), 37);
  p = addPullEvent(p, { status: 'pulling a', digest: 'a', total: 300, completed: 100 });
  assert.equal(p.completed, 150, 'a layer never counts backwards');
  p = addPullEvent(p, { status: 'pulling b', digest: 'b', total: 100, completed: 500 });
  assert.equal(p.completed, 250, 'a layer never counts past its size');
  p = addPullEvent(p, { status: 'verifying sha256 digest' });
  assert.equal(p.step, 'verifying');
  p = addPullEvent(p, { status: 'success' });
  assert.equal(percentOf(p), 100);
  assert.equal(stepOf('writing manifest'), 'finishing');
});

test('a failure message reads as a kind, the message itself never shown', () => {
  assert.equal(failureKind('write /x: no space left on device'), 'disk');
  assert.equal(failureKind('ENOSPC'), 'disk');
  assert.equal(failureKind('pull model manifest: file does not exist'), 'notFound');
  assert.equal(failureKind('connect ECONNREFUSED 127.0.0.1:11434'), 'unavailable');
  assert.equal(failureKind('fetch failed'), 'network');
  assert.equal(failureKind('timed out'), 'network');
  assert.equal(failureKind('dial tcp: lookup registry.ollama.ai: no such host'), 'network');
  assert.equal(failureKind('something odd'), 'other');
});
