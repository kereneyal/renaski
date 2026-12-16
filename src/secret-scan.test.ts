import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanText, secretFileName } from './secret-scan';

// Each key is assembled at run time, so this file never carries one whole.
const RANDOM = 'q7Zr2LmK9vXw4TnB8pYc3HdJ6sFg1QaE5uRo0WiV';
const join = (...parts: string[]): string => parts.join('');

const SHAPES: [string, string][] = [
  ['Anthropic key', join('sk-', 'ant-api03-', RANDOM)],
  ['OpenAI key', join('sk-', 'proj-', RANDOM)],
  ['GitHub token', join('gh', 'p_', RANDOM)],
  ['AWS access key', join('AK', 'IA', 'Q7ZR2LMK9VXW4TNB')],
  ['Google API key', join('AI', 'za', RANDOM.slice(0, 35))],
  ['Slack token', join('xo', 'xb-', '1234567-', RANDOM.slice(0, 20))],
  ['Telegram bot token', join('583920174', ':AA', RANDOM.slice(0, 33))],
  ['Discord webhook', join('https://discord.com/api/', 'webhooks/', '9182736450/', RANDOM, RANDOM.slice(0, 20))],
  ['private key', join('-----BEGIN ', 'RSA PRIVATE KEY-----')],
];

for (const [kind, value] of SHAPES) {
  test(`scanText finds a ${kind}`, () => {
    const findings = scanText('a.ts', `first line\nconst k = "${value}";\n`);
    assert.deepEqual(findings, [{ path: 'a.ts', line: 2, kind }]);
  });
}

test('a finding never carries the value', () => {
  const value = join('sk-', 'ant-api03-', RANDOM);
  const [finding] = scanText('a.ts', value);
  assert.ok(finding);
  assert.doesNotMatch(JSON.stringify(finding), new RegExp(RANDOM));
});

test('placeholders and documentation shapes are passed over', () => {
  const text = [
    join('ANTHROPIC_API_KEY=sk-', 'ant-xxxxxxxxxxxxxxxxxxxxxxxx'),
    join('sk-', 'ant-api03-abcdefghijklmnopqrstuvwxyz'),
    join('OPENAI_API_KEY=sk-', 'your-key-goes-here-and-is-long-enough'),
    join('AK', 'IA', 'IOSFODNN7EXAMPLE'),
    'mask: sk-ant-***',
    join('sk-', 'ant-api03-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'),
    join('sk-', 'ant-api03-SECRETSECRETSECRETSECRETSECRET'),
  ].join('\n');
  assert.deepEqual(scanText('README.md', text), []);
});

test('a line marked allow is passed over', () => {
  const value = join('gh', 'p_', RANDOM);
  assert.deepEqual(scanText('a.ts', `const t = "${value}"; // secret-scan: allow`), []);
});

test('one finding per line, even with two shapes on it', () => {
  const line = `${join('sk-', 'ant-api03-', RANDOM)} ${join('gh', 'p_', RANDOM)}`;
  assert.equal(scanText('a.ts', line).length, 1);
});

test('secretFileName names environment files but not the example', () => {
  assert.equal(secretFileName('.env'), true);
  assert.equal(secretFileName('deploy/.env.production'), true);
  assert.equal(secretFileName('.env.example'), false);
  assert.equal(secretFileName('src/env.ts'), false);
  assert.equal(secretFileName('docs/.envrc.md'), false);
});
