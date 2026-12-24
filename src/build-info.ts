import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { APP_ROOT } from './app-root';

/*
 * Which build is running (the About & Updates screen). `npm run build` writes
 * dist/build-info.json (scripts/build-info.cjs): the version, the commit and
 * the moment of the build. The running process reads it ONCE, when it starts,
 * so a build made since — a `npm run build` in another terminal — shows up
 * as "restart required" instead of being mistaken for what runs. Nothing here
 * guesses: a field the build did not record is null, and the page says
 * Unknown. A packaged desktop app is built with no commit at all.
 */

const BUILD_INFO_FILE = path.join(APP_ROOT, 'dist', 'build-info.json');

const BuildInfoSchema = z.object({
  version: z.string().nullable().catch(null),
  commit: z.string().regex(/^[0-9a-f]{40}$/).nullable().catch(null),
  dirty: z.boolean().nullable().catch(null),
  builtAt: z.string().datetime().nullable().catch(null),
});

export type BuildInfo = z.infer<typeof BuildInfoSchema>;

const UNKNOWN: BuildInfo = { version: null, commit: null, dirty: null, builtAt: null };

/** A build-info file's text read, or every field unknown. Pure. */
export function parseBuildInfo(text: string | null): BuildInfo {
  if (text === null) return UNKNOWN;
  try {
    const parsed = BuildInfoSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}

/** The build on disk now (it may be newer than the one running). */
export function readBuildInfo(file: string = BUILD_INFO_FILE): BuildInfo {
  try {
    return parseBuildInfo(readFileSync(file, 'utf8'));
  } catch {
    return UNKNOWN;
  }
}

/** The build this process started from. */
export const RUNNING_BUILD: BuildInfo = readBuildInfo();
