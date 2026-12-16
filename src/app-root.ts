import path from 'node:path';

/*
 * Where Renaski's own files are, whatever folder the process was started in
 * (ADR 1064, B2). This file sits at `src/app-root.ts` under tsx and at
 * `dist/app-root.js` once built, so its parent is the install's root in both;
 * a desktop app starts the processes from its own bundle with any working
 * directory. Nothing here reads the working directory.
 */

/** The install's root: the folder holding package.json, prisma/ and src/web/public/. */
export const APP_ROOT = appRootFrom(__dirname);

/** The browser modules, styles and fonts the dashboard serves at /static. */
export const PUBLIC_DIR = path.join(APP_ROOT, 'src', 'web', 'public');

/** The root for a module in `src/` or `dist/`: the folder above it. Pure. */
export function appRootFrom(moduleDir: string): string {
  return path.resolve(moduleDir, '..');
}

/** A file under the public folder, by its name there. */
export function publicFile(name: string): string {
  return path.join(PUBLIC_DIR, name);
}
