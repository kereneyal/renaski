import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executableOnPath, smokeAiSettings } from './route-smoke-ai';

/*
 * Imported first by route-smoke.ts, before anything reads the configuration:
 * the one folder this run's folder source may read (ADR 0062). Outside the
 * launcher only the roots APPLYPACK_INBOX_ROOTS names are read. The run makes
 * a fresh folder of its own and overrides whatever the environment named, so
 * it never writes into, or deletes, a folder somebody else uses.
 */
export const SMOKE_INBOX = mkdtempSync(join(tmpdir(), 'applypack-smoke-inbox-'));
process.env.APPLYPACK_INBOX_ROOTS = SMOKE_INBOX;

/*
 * The smoke's AI settings, for this process and its children only (route-smoke-ai.ts): CI's provider when none was given,
 * and no real CLI and no API key. Nothing is written to a file or to the caller's environment.
 */
const ai = smokeAiSettings(process.env, (name) => executableOnPath(name));
process.env.AI_PROVIDER = ai.AI_PROVIDER;
process.env.CLAUDE_CODE_BIN = ai.CLAUDE_CODE_BIN;
for (const key of ai.dropKeys) delete process.env[key];
