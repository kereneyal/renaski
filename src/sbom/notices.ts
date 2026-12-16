import { createHash } from 'node:crypto';
import type { Component, Inventory } from './model';
import { rightsSection, type RightsNoticeRecord } from '../brand/rights-notice';
import { codecFreeStatement, componentId, replacementSteps, REVIEWED_LGPL, type SourceArchives } from './lgpl-policy';

/*
 * The third-party notices of a package, as one text file (ADR 1064, P3-0 and
 * P3-0b). Pure: licence texts arrive through `readText`. A licence text is
 * printed once and lists everything it covers; a package that declares MIT and
 * ships no file gets the standard permission text with the author its manifest
 * names, and says so; anything else with no text is listed as MISSING, never
 * filled in from memory. The product's own licence, with the upstream copyright
 * holders it names, comes first; the LGPL libraries come with where their source
 * is; versions that were worked out rather than stated, or not found, are listed
 * so a reader is never told more than is known.
 */

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

export type ReadText = (path: string) => string | null;

export interface NoticesResult {
  text: string;
  /** Components whose licence text is not in the output: the person has to supply it before the package is redistributed. */
  missing: string[];
  /** Components whose text had to be written from the SPDX template and the manifest's author. */
  reconstructed: string[];
}

function normalise(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim();
}

/** Whether a licence file is a placeholder that points elsewhere rather than being a licence. */
function isPlaceholder(t: string): boolean {
  return /^\s*see (the )?licen[cs]e/i.test(t) && t.length < 200;
}

const label = (c: Component): string => `${c.name} ${c.version}`;

export function buildNotices(inventory: Inventory, readText: ReadText, rights?: RightsNoticeRecord, sources?: SourceArchives): NoticesResult {
  const groups = new Map<string, { text: string; users: string[] }>();
  const missing: string[] = [];
  const reconstructed: string[] = [];
  const headers: string[] = [];
  const referenced: string[] = [];
  const addText = (key: string, text: string, user: string): void => {
    const g = groups.get(key) ?? { text, users: [] };
    g.users.push(user);
    groups.set(key, g);
  };

  const app = inventory.components.find((c) => c.ref.startsWith('app:'));
  const productText = app ? app.licenseFiles.map((f) => readText(f)).filter((t): t is string => t !== null && t.trim().length > 0).map(normalise) : [];

  for (const c of inventory.components) {
    headers.push(`- ${label(c)} — ${c.license.expression || 'NO LICENCE DECLARED'}${c.supplier ? ` — ${c.supplier}` : ''}${c.source ? ` — ${c.source}` : ''}`);
    if (c.ref.startsWith('app:')) continue;
    const html = c.licenseFiles.filter((f) => f.endsWith('.html'));
    if (html.length > 0) referenced.push(`- ${label(c)}: see ${html.join(', ')} in the package`);
    const texts = c.licenseFiles.filter((f) => !f.endsWith('.html')).map((f) => readText(f)).filter((t): t is string => t !== null && t.trim().length > 0 && !isPlaceholder(t));
    if (texts.length > 0) {
      for (const t of texts) addText(createHash('sha256').update(normalise(t)).digest('hex'), normalise(t), label(c));
      continue;
    }
    if (html.length > 0) continue;
    // The owner's rights notice is the basis of the icon, printed in its own section; it is not a licence text the package lacks.
    if (rights && c.ref === 'asset:app-icon') continue;
    if (c.ref.startsWith('npm:') && c.license.expression === 'MIT' && c.supplier) {
      const t = `MIT License\n\nCopyright (c) ${c.supplier}\n\n${MIT}`;
      addText(createHash('sha256').update(t).digest('hex'), t, label(c));
      reconstructed.push(c.ref);
      continue;
    }
    missing.push(c.ref);
  }

  const lgpl = inventory.components.filter((c) => c.correspondingSource.length > 0);
  const lgplLines = lgpl.flatMap((c) => [`- ${label(c)}: ${c.correspondingSource.join(', ')}`]);
  // The replacement steps and the Electron the FFmpeg library comes from are read from the package and the reviewed
  // list (src/sbom/lgpl-policy.ts), never written in by hand: a notice about another build would be wrong.
  const replaceable = REVIEWED_LGPL.filter((r) => lgpl.some((c) => componentId(c.ref) === r.id));
  const ffmpegShipped = lgpl.some((c) => componentId(c.ref) === 'ffmpeg');
  const electronVersion = inventory.components.find((c) => c.ref.startsWith('native:electron@'))?.version ?? 'unknown';
  const versionNotes = inventory.components
    .filter((c) => c.ref.startsWith('native:') && (c.resolution === 'derived' || c.resolution === 'unresolved' || c.resolution === 'unbound'))
    .map((c) => `- ${label(c)}: version ${c.resolution === 'derived' ? 'worked out from other facts, not stated by the component' : 'not known'}`);

  const body = [...groups.values()]
    .sort((a, b) => (a.users[0]! < b.users[0]! ? -1 : 1))
    .map((g) => `${'='.repeat(78)}\nUsed by: ${g.users.sort().join(', ')}\n${'='.repeat(78)}\n\n${g.text}\n`);
  const text = [
    'Third-party notices for Renaski Desktop',
    '',
    'THIS PRODUCT',
    '',
    'Renaski is free software released under the MIT licence below. It is a fork of ApplyPack (https://github.com/applypack/applypack); the copyright of the upstream author is kept in the licence, with that of the contributors to this fork.',
    '',
    ...(productText.length ? productText.flatMap((t) => [t, '']) : ['(the licence file of the product is not in the package)', '']),
    'It includes the components listed below. This file is generated from the package itself; the SBOM that goes with it lists the same components.',
    '',
    'COMPONENTS',
    ...headers.sort(),
    '',
    ...(lgplLines.length
      ? [
          'LGPL LIBRARIES AND THEIR SOURCE',
          '',
          'The libraries below are covered by the GNU Lesser General Public License, version 2.1 or later (the text follows). They are separate files in the package (shared libraries), loaded by the programs that use them.',
          ...(ffmpegShipped ? [codecFreeStatement(electronVersion)] : []),
          'Renaski does not modify these libraries. The FFmpeg library is built by Electron from the FFmpeg source with the patches Electron applies (the Electron patch set and build arguments are in its corresponding source archive): those patches are Electron\'s, not Renaski\'s.',
          'The corresponding source of each library is at the address given for it here, and in the source archive named for it under SOURCE ARCHIVES:',
          ...lgplLines.sort(),
          '',
          'SOURCE ARCHIVES',
          '',
          ...(sources
            ? [
                `A Renaski release attaches these files to its page under ${sources.releasesUrl}, beside the disk images, when it is published. The release lists the SHA-256 of each:`,
                ...sources.archives.map((a) => `- ${a.file}: ${a.library} ${a.version}, from ${a.upstream}`),
              ]
            : ['The names of the source archives are not recorded in this build; the addresses above have the source.']),
          '',
          'REPLACING AN LGPL LIBRARY',
          '',
          ...replacementSteps(replaceable),
          '',
        ]
      : []),
    ...(rights ? [rightsSection(rights), ''] : []),
    ...(referenced.length ? ['LICENCE TEXTS IN FILES OF THE PACKAGE', ...referenced.sort(), ''] : []),
    ...(versionNotes.length ? ['VERSIONS NOT STATED BY THE COMPONENT', ...versionNotes.sort(), ''] : []),
    'LICENCE TEXTS',
    '',
    ...body,
    ...(missing.length ? ['', 'LICENCE TEXT NOT IN THIS FILE (to be supplied before redistribution)', ...missing.sort().map((m) => `- ${m}`)] : []),
    '',
  ].join('\n');
  return { text, missing: missing.sort(), reconstructed: reconstructed.sort() };
}
