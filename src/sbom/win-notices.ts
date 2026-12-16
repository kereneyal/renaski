import type { Component, Inventory } from './model';
import { buildNotices, type NoticesResult, type ReadText } from './notices';

/*
 * The Windows app's third-party notices. The component list and the licence
 * texts are notices.ts's; its LGPL part describes re-signing a macOS app, so it
 * is left out and this one written for Windows takes its place. A source that
 * is not on record is said to be missing: such a package may not be published.
 */

const FOLDERS: Readonly<Record<string, string>> = {
  ffmpeg: 'ffmpeg.dll, in the folder Renaski is installed in',
  libiconv: 'resources\\app\\node_modules\\@embedded-postgres\\windows-x64\\native\\bin\\libiconv-2.dll',
  libintl: 'resources\\app\\node_modules\\@embedded-postgres\\windows-x64\\native\\bin\\libintl-9.dll',
};
const idOf = (c: Component): string => c.ref.replace(/^native:/, '').replace(/@.*$/, '');

export function buildWindowsNotices(inventory: Inventory, readText: ReadText): NoticesResult {
  const lgpl = inventory.components.filter((c) => c.license.applies.some((l) => l.startsWith('LGPL')));
  const base = buildNotices({ ...inventory, components: inventory.components.map((c) => ({ ...c, correspondingSource: [] })) }, readText);
  if (lgpl.length === 0) return base;
  const section = [
    'LGPL LIBRARIES (GNU Lesser General Public License, version 2.1 or later)',
    '',
    'These are separate DLL files, loaded by the programs that use them. Renaski does not modify them.',
    ...lgpl.map((c) => `- ${c.name} ${c.version}: ${FOLDERS[idOf(c)] ?? 'in the package'}. Source: ${c.correspondingSource.length > 0 ? c.correspondingSource.join(', ') : 'NOT ON RECORD; this package is for internal validation and may not be published'}`),
    '',
    'To use your own build of one of them: quit Renaski, keep a copy of the DLL, put an x64 build with the same name and the same exported functions in its place, and start Renaski. An update of Renaski puts the original back.',
    '',
    '',
  ].join('\n');
  return { ...base, text: `${section}${base.text}` };
}
