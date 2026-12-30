import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The assistant reads and never writes (ADR 1084). Its only database file is
 * tools.ts; no other file of the module, nor its route or its run, may name a
 * Prisma write, a sender, a model call or a network request.
 */

const HERE = __dirname;
const WEB = join(HERE, '..', 'web');
const FILES = [
  ...readdirSync(HERE).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => join(HERE, f)),
  join(WEB, 'assistant-run.ts'),
  join(WEB, 'routes', 'assistant.tsx'),
  join(WEB, 'pages', 'assistant.tsx'),
];

const WRITES = /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(|\$executeRaw|\$queryRawUnsafe|\$transaction/;
const OUTWARD = /from '\.\.\/(notifier|notify\/|ai-runtime|ai-provider|mail\/|contacts\/store|approvals\/store)|fetch\(|sendTelegram|sendMail|broadcast\(/;

describe('the assistant is read-only', () => {
  for (const file of FILES) {
    const src = readFileSync(file, 'utf8');
    it(`${file.slice(HERE.length - 9)} names no database write`, () => {
      assert.doesNotMatch(src, WRITES);
    });
    it(`${file.slice(HERE.length - 9)} names no sender, model or network call`, () => {
      assert.doesNotMatch(src, OUTWARD);
    });
  }

  it('touches the database in tools.ts only', () => {
    for (const file of FILES.filter((f) => !f.endsWith('tools.ts'))) assert.doesNotMatch(readFileSync(file, 'utf8'), /from '\.\.\/(\.\.\/)?db'/, file);
  });

  it('never selects a contact’s email or phone, a resume or a credential', () => {
    const src = readFileSync(join(HERE, 'tools.ts'), 'utf8');
    assert.doesNotMatch(src, /email: true|phone: true|resumeText|appliedResumeText|aiKeys|sourceKeys|token/);
  });

  it('logs the plan and the tools, never the question', () => {
    const src = readFileSync(join(WEB, 'assistant-run.ts'), 'utf8');
    const logs = [...src.matchAll(/logger\.\w+\(([^)]*)\)/g)].map((m) => m[1]!);
    assert.ok(logs.length > 0);
    for (const line of logs) assert.doesNotMatch(line, /question|words|names|title|summary/);
    const route = readFileSync(join(WEB, 'routes', 'assistant.tsx'), 'utf8');
    for (const m of route.matchAll(/logger\.\w+\(([^)]*)\)/g)) assert.doesNotMatch(m[1]!, /question|form|reply|message/);
  });
});
