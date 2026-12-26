import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { peVersionString, readPe, type PeInfo } from '../packaging/pe';
import { readInstalledPackages } from '../packaging/prisma-cli-prune-io';
import type { WindowsRecord } from '../packaging/win-record';
import { authorOf, firstMatch, licenseOf, listEntries, purlNpm, sourceOf, type Entry, type PackageJson } from './inventory';
import { detectLicenseText, evaluateLicense } from './licenses';
import type { Component, Finding, Inventory } from './model';
import { THIRD_PARTY_PREFIX, electronBound, entryFor, notoSansHebrewProblems, type ThirdPartyIndex } from './third-party';

/*
 * The inventory of an unpacked Windows app, by reading it: the Windows twin of
 * inventory.ts, whose macOS rules it neither shares nor changes. Every file has
 * one owner or is reported; a version is what the file states about itself; a
 * recorded licence text is used only for the very version it was recorded for.
 * What is not known is a blocker, never a guess.
 */

const APP = 'resources/app';
const NM = `${APP}/node_modules`;
export const WIN_PG = `${NM}/@embedded-postgres/windows-x64/native`;
export const WIN_NOTICES = 'resources/licenses/THIRD_PARTY_NOTICES.txt';

interface WinLib {
  id: string;
  name: string;
  files: RegExp;
  license: string;
  supplier: string;
  source: string;
}

/** The libraries beside the Postgres server, by file name. */
const PG_LIBS: readonly WinLib[] = [
  { id: 'openssl', name: 'OpenSSL', files: /^lib(?:crypto|ssl)-3-x64\.dll$/, license: 'Apache-2.0', supplier: 'The OpenSSL Project', source: 'https://www.openssl.org/' },
  { id: 'icu', name: 'ICU', files: /^icu(?:dt|in|uc)\d+\.dll$/, license: 'ICU', supplier: 'Unicode, Inc.', source: 'https://icu.unicode.org/' },
  { id: 'libxml2', name: 'libxml2', files: /^libxml2\.dll$/, license: 'MIT', supplier: 'Daniel Veillard and contributors', source: 'https://gitlab.gnome.org/GNOME/libxml2' },
  { id: 'libxslt', name: 'libxslt', files: /^libxslt\.dll$/, license: 'MIT', supplier: 'Daniel Veillard and contributors', source: 'https://gitlab.gnome.org/GNOME/libxslt' },
  { id: 'libiconv', name: 'GNU libiconv', files: /^libiconv-2\.dll$/, license: 'LGPL-2.1-or-later', supplier: 'Free Software Foundation', source: 'https://www.gnu.org/software/libiconv/' },
  { id: 'libintl', name: 'GNU gettext (libintl)', files: /^libintl-9\.dll$/, license: 'LGPL-2.1-or-later', supplier: 'Free Software Foundation', source: 'https://www.gnu.org/software/gettext/' },
  { id: 'zlib', name: 'zlib', files: /^zlib1\.dll$/, license: 'Zlib', supplier: 'Jean-loup Gailly and Mark Adler', source: 'https://zlib.net/' },
  { id: 'zstd', name: 'Zstandard', files: /^libzstd\.dll$/, license: 'BSD-3-Clause OR GPL-2.0-only', supplier: 'Meta Platforms', source: 'https://github.com/facebook/zstd' },
  { id: 'lz4', name: 'LZ4', files: /^liblz4\.dll$/, license: 'BSD-2-Clause', supplier: 'Yann Collet', source: 'https://github.com/lz4/lz4' },
  { id: 'msvc-runtime', name: 'Microsoft Visual C++ runtime', files: /^(?:vcruntime140|vcruntime140_1|msvcp140)\.dll$/, license: 'LicenseRef-Microsoft-Visual-C-Redistributable-2026', supplier: 'Microsoft Corporation', source: 'https://visualstudio.microsoft.com/license-terms/vs2026-ga-visualcpp-v14-redist-runtime/' },
];

/** Electron's own files at the top of the app; any other name there belongs to nobody. electron-builder renames electron.exe and its crash helper, electron_wer.dll. */
const ELECTRON_FILES = /^(?:Renaski\.exe|chrome_(?:100|200)_percent\.pak|resources\.pak|icudtl\.dat|snapshot_blob\.bin|v8_context_snapshot\.bin|Renaski_wer\.dll|libEGL\.dll|libGLESv2\.dll|vulkan-1\.dll|dxcompiler\.dll|dxil\.dll|version|locales\/[A-Za-z0-9-]+\.pak)$/;
const ELECTRON_LICENCES = ['LICENSE.electron.txt', 'LICENSES.chromium.html'];

/** Data files the app carries from other projects, as inventory.ts records them for macOS. */
const ASSETS: readonly { id: string; re: RegExp; name: string; version: string; license: string; supplier: string; source: string }[] = [
  { id: 'liberation-sans', re: /^(?:src|dist)\/resume\/fonts\//, name: 'Liberation Sans', version: '2.1.5', license: 'OFL-1.1', supplier: 'Red Hat, Inc. (Liberation Fonts)', source: 'https://github.com/liberationfonts/liberation-fonts' },
  { id: 'noto-sans-hebrew', re: /^src\/web\/public\/fonts\/noto-sans-hebrew\//, name: 'Noto Sans Hebrew', version: '3.001', license: 'OFL-1.1', supplier: 'The Noto Project Authors (Google)', source: 'https://github.com/notofonts/hebrew' },
  { id: 'lucide', re: /^src\/web\/LICENSE-lucide\.txt$/, name: 'Lucide icons', version: 'unknown', license: 'ISC', supplier: 'Lucide Contributors; portions Cole Bemis (Feather, MIT)', source: 'https://lucide.dev' },
  { id: 'docx-preview', re: /^src\/web\/public\/vendor\/(?:docx-preview\.min\.js|LICENSE-docx-preview\.txt)$/, name: 'docx-preview', version: '0.4.1', license: 'Apache-2.0', supplier: 'Volodymyr Baydalka', source: 'https://github.com/VolodymyrBaydalka/docxjs' },
  { id: 'jszip-browser', re: /^src\/web\/public\/vendor\/(?:jszip\.min\.js|LICENSE-jszip\.md)$/, name: 'JSZip (browser build)', version: '3.10.2', license: 'MIT', supplier: 'Stuart Knightley and contributors', source: 'https://github.com/Stuk/jszip' },
];

const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense)([-._].*)?$/i;
const sha256 = (d: Buffer): string => createHash('sha256').update(d).digest('hex');

/** "67, 1, 0, 0" (ICU's way) and "3.5.9" alike, without trailing zeros past the second part of a four-part number. */
export function statedVersion(raw: string | null): string {
  if (!raw) return 'unknown';
  const parts = raw.split(/[.,]\s*/).map((p) => p.trim());
  if (!parts.every((p) => /^\d+$/.test(p))) return /^[\w.+-]+$/.test(raw) ? raw : 'unknown';
  while (parts.length > 2 && parts.length === 4 && parts[3] === '0' && parts[2] === '0') parts.splice(2, 2);
  return parts.join('.');
}

export interface WinInventoryOptions {
  record: WindowsRecord;
  thirdParty: ThirdPartyIndex;
}

export function buildWindowsInventory(root: string, { record, thirdParty }: WinInventoryOptions): Inventory {
  const entries = listEntries(root);
  const components = new Map<string, Component>();
  const findings: Finding[] = [];
  const find = (level: Finding['level'], code: string, component: string, message: string): void => void findings.push({ level, code, component, message });
  const add = (c: Pick<Component, 'ref' | 'type' | 'name' | 'version' | 'supplier' | 'source' | 'evidence'> & { license: string } & Partial<Omit<Component, 'license'>>): Component => {
    const full: Component = { purl: `pkg:generic/${c.ref.replace(/^[a-z]+:/, '').replace(/@.*$/, '')}@${c.version}`, arch: 'any', licenseFiles: [], paths: [], binaries: [], resolution: 'exact', correspondingSource: [], fileCount: 0, notes: [], ...c, license: evaluateLicense(c.license) };
    components.set(full.ref, full);
    return full;
  };
  const has = (p: string): boolean => fs.existsSync(path.join(root, p));

  const pkgFile = path.join(root, APP, 'package.json');
  if (!fs.existsSync(pkgFile)) throw new Error(`not an unpacked Renaski app for Windows: ${APP}/package.json is missing`);
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')) as PackageJson;
  const appRef = `app:${pkg.name}@${pkg.version}`;
  add({ ref: appRef, type: 'application', name: pkg.name ?? 'renaski', version: pkg.version ?? '0.0.0', license: licenseOf(pkg), supplier: authorOf(pkg), source: sourceOf(pkg), evidence: 'package.json', paths: [APP], licenseFiles: has(`${APP}/LICENSE`) ? [`${APP}/LICENSE`] : [], notes: ['Renaski itself: a fork of ApplyPack (MIT); see THIRD_PARTY_NOTICES.md.'] });

  /** What the licence record gives a native part: only for the version it was recorded for. */
  const recorded = (id: string, version: string): Pick<Component, 'licenseFiles' | 'correspondingSource' | 'resolution'> => {
    const entry = entryFor(thirdParty, id, version);
    if (version === 'unknown') return { licenseFiles: [], correspondingSource: [], resolution: 'unresolved' };
    if (!entry || entry.version !== version) return { licenseFiles: [], correspondingSource: [], resolution: 'exact' };
    return { licenseFiles: entry.files.map((f) => `${THIRD_PARTY_PREFIX}${f}`), correspondingSource: entry.correspondingSource, resolution: 'exact' };
  };

  // npm packages, any depth.
  const npm = new Map<string, string>();
  for (const { path: rel } of readInstalledPackages(path.join(root, APP))) {
    const dir = `${APP}/${rel}`;
    const p = JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8')) as PackageJson;
    if (!p.name || !p.version) continue;
    const files = fs.readdirSync(path.join(root, dir)).filter((n) => LICENSE_FILE.test(n)).map((n) => `${dir}/${n}`);
    const license = licenseOf(p) || files.map((f) => detectLicenseText(fs.readFileSync(path.join(root, f), 'utf8'))).find(Boolean) || '';
    const ref = `npm:${dir.slice(NM.length + 1)}@${p.version}`;
    add({ ref, type: 'library', name: p.name, version: p.version, purl: purlNpm(p.name, p.version), license, supplier: authorOf(p), source: sourceOf(p), evidence: 'package.json', licenseFiles: files, paths: [dir] });
    npm.set(dir, ref);
  }
  const npmDirs = [...npm.keys()].sort((a, b) => b.length - a.length);

  // Postgres, and the libraries beside it.
  const owners = new Map<string, string>();
  const postgres = `${WIN_PG}/bin/postgres.exe`;
  let pgRef: string | null = null;
  if (has(postgres)) {
    const version = statedVersion(peVersionString(fs.readFileSync(path.join(root, postgres)), 'ProductVersion'));
    pgRef = `native:postgresql@${version}`;
    add({ ref: pgRef, type: 'application', name: 'PostgreSQL', version, arch: 'x64', license: 'PostgreSQL', supplier: 'PostgreSQL Global Development Group, built and signed by EDB', source: 'https://www.postgresql.org/', evidence: 'binary-string', paths: [WIN_PG], ...recorded('postgresql', version) });
  }
  for (const e of entries) {
    if (!e.path.startsWith(`${WIN_PG}/bin/`)) continue;
    const name = path.posix.basename(e.path);
    const lib = PG_LIBS.find((l) => l.files.test(name.toLowerCase()));
    if (!lib) {
      if (!/^(?:postgres|initdb|pg_ctl)\.exe$|^libpq\.dll$/.test(name)) owners.set(e.path, 'nobody');
      continue;
    }
    const version = statedVersion(peVersionString(fs.readFileSync(e.abs), 'ProductVersion'));
    const ref = `native:${lib.id}@${version}`;
    if (!components.has(ref)) add({ ref, type: 'library', name: lib.name, version, arch: 'x64', license: lib.license, supplier: lib.supplier, source: lib.source, evidence: version === 'unknown' ? 'file-name' : 'binary-string', ...recorded(lib.id, version) });
    owners.set(e.path, ref);
  }

  // Electron, and what of it has a licence of its own.
  const electron = has('version') ? fs.readFileSync(path.join(root, 'version'), 'utf8').trim() : 'unknown';
  const bound = electronBound(thirdParty, electron) && electron === record.electron.version;
  const electronRef = `native:electron@${electron}`;
  const licences = ELECTRON_LICENCES.map((n) => `resources/licenses/${n}`).filter(has);
  const chromium = licences.filter((f) => f.endsWith('.html'));
  const chromiumText = chromium.map((f) => fs.readFileSync(path.join(root, f), 'utf8').toLowerCase()).join('');
  add({ ref: electronRef, type: 'framework', name: 'Electron', version: electron, arch: 'x64', license: 'MIT', supplier: 'OpenJS Foundation and Electron contributors', source: 'https://www.electronjs.org/', evidence: 'package.json', licenseFiles: licences });
  if (!bound) find('blocker', 'electron-unbound', electronRef, `the package carries Electron ${electron}, the Windows record is for ${record.electron.version}`);
  const part = (id: string, name: string, file: RegExp, license: string, supplier: string, source: string): void => {
    const own = entries.filter((e) => file.test(e.path));
    if (own.length === 0) return;
    const entry = bound ? entryFor(thirdParty, id) : undefined;
    // A vendor's own statement in the file counts before the record.
    const stated = statedVersion(peVersionString(fs.readFileSync(own[0]!.abs), 'ProductVersion'));
    const version = stated !== 'unknown' ? stated : (entry?.version ?? 'unknown');
    const covered = chromiumText.includes(name.split(' ')[0]!.toLowerCase()) ? chromium : [];
    add({ ref: `native:${id}`, type: 'library', name, version, arch: 'x64', license, supplier, source, evidence: stated !== 'unknown' ? 'binary-string' : 'third-party-record', licenseFiles: [...(entry?.files.map((f) => `${THIRD_PARTY_PREFIX}${f}`) ?? []), ...covered], correspondingSource: entry?.correspondingSource ?? [], resolution: stated !== 'unknown' ? 'exact' : entry ? 'derived' : 'unresolved', notes: entry && stated === 'unknown' ? [`The file states no version; this is the one Electron ${electron} is built from.`] : [] });
    for (const e of own) owners.set(e.path, `native:${id}`);
  };
  part('ffmpeg', 'FFmpeg (ffmpeg.dll)', /^ffmpeg\.dll$/, 'LGPL-2.1-or-later', 'FFmpeg developers, built by Electron', 'https://ffmpeg.org/');
  part('swiftshader', 'SwiftShader (Vulkan)', /^vk_swiftshader(?:\.dll|_icd\.json)$/, 'Apache-2.0', 'Google', 'https://swiftshader.googlesource.com/SwiftShader');
  part('d3dcompiler', 'Microsoft Direct3D shader compiler', /^d3dcompiler_47\.dll$/, 'LicenseRef-Microsoft-Windows-SDK-Distributable', 'Microsoft Corporation, shipped by Electron', 'https://learn.microsoft.com/en-us/windows/win32/directx-sdk--august-2009-');
  if (has('Renaski.exe')) {
    for (const [id, name, license, supplier, source, pattern] of [
      ['chromium', 'Chromium', 'BSD-3-Clause', 'The Chromium Authors', 'https://www.chromium.org/', /Chrome\/(\d+\.\d+\.\d+\.\d+)/],
      ['nodejs', 'Node.js', 'MIT', 'OpenJS Foundation and Node.js contributors', 'https://nodejs.org/', /\bv(24\.\d+\.\d+)\b/],
    ] as const) {
      const version = firstMatch(path.join(root, 'Renaski.exe'), pattern) ?? 'unknown';
      add({ ref: `native:${id}@${version}`, type: 'library', name, version, arch: 'x64', license, supplier, source, evidence: 'binary-string', licenseFiles: chromium, notes: ['Built into the Electron program.'] });
      if (version === 'unknown') find('review', 'version-unknown', id, 'the version cannot be read from the program');
    }
  }
  for (const a of ASSETS) if (entries.some((e) => e.path.startsWith(`${APP}/`) && a.re.test(e.path.slice(APP.length + 1)))) add({ ref: `asset:${a.id}`, type: 'data', name: a.name, version: a.version, license: a.license, supplier: a.supplier, source: a.source, evidence: 'repository' });

  const owner = (e: Entry): string | null => {
    const set = owners.get(e.path);
    if (set) return set === 'nobody' ? null : set;
    if (pgRef && e.path.startsWith(`${WIN_PG}/`)) return pgRef;
    if (e.path.startsWith(`${NM}/`)) return npm.get(npmDirs.find((d) => e.path.startsWith(`${d}/`)) ?? '') ?? null;
    if (e.path.startsWith(`${APP}/`)) {
      const inApp = e.path.slice(APP.length + 1);
      const asset = ASSETS.find((a) => a.re.test(inApp));
      return asset ? `asset:${asset.id}` : appRef;
    }
    if (e.path === WIN_NOTICES) return appRef;
    return ELECTRON_FILES.test(e.path) || licences.includes(e.path) ? electronRef : null;
  };
  const unclaimed: string[] = [];
  const noto: Record<string, string> = {};
  for (const e of entries) {
    const c = components.get(owner(e) ?? '');
    if (!c) {
      unclaimed.push(e.path);
      continue;
    }
    c.fileCount += 1;
    const name = path.posix.basename(e.path);
    if (c.ref.startsWith('asset:') && /licen[cs]e/i.test(name)) c.licenseFiles.push(e.path);
    if (c.ref === 'asset:noto-sans-hebrew') noto[name] = sha256(fs.readFileSync(e.abs));
    let pe: PeInfo | null;
    try {
      pe = readPe(fs.readFileSync(e.abs));
    } catch {
      pe = null;
      find('blocker', 'binary-unreadable', c.ref, `${e.path} says it is a Windows program or library and does not read as one`);
    }
    if (!pe) continue;
    c.binaries.push(`${e.path} (${pe.machine})`);
    if (pe.machine !== 'x64') find('blocker', 'wrong-architecture', c.ref, `${e.path} is ${pe.machine}, not x64`);
    if (c.ref.startsWith('npm:') || c.ref.startsWith('app:')) find('blocker', 'native-binary-in-package', c.ref, `a native file no component names: ${e.path}`);
  }
  const font = components.get('asset:noto-sans-hebrew');
  if (font) {
    const problems = notoSansHebrewProblems(thirdParty, noto);
    const entry = entryFor(thirdParty, 'noto-sans-hebrew');
    if (problems.length === 0 && entry) font.licenseFiles = entry.files.map((f) => `${THIRD_PARTY_PREFIX}${f}`);
    else find('blocker', 'asset-unbound', font.ref, `Noto Sans Hebrew is not the font the record binds: ${problems.join('; ')}`);
  }

  for (const c of components.values()) {
    if (c.license.status === 'denied') find('blocker', 'license-denied', c.ref, `${c.license.expression}: ${c.license.reason}`);
    else if (c.license.status === 'unknown') find('blocker', 'license-unknown', c.ref, c.license.reason || 'the licence is unknown');
    else if (c.license.status === 'review') find('review', 'license-review', c.ref, `${c.license.expression}: ${c.license.reason}`);
    if (c.ref.startsWith('native:') && c.version === 'unknown') find('blocker', 'version-unknown', c.ref, 'the file states no version and none is recorded');
    if (c.ref.startsWith('native:') && c.licenseFiles.length === 0) find('blocker', 'native-license-text-missing', c.ref, `no licence text is recorded for ${c.name} ${c.version}`);
    if (c.license.applies.some((l) => l.startsWith('LGPL')) && c.correspondingSource.length === 0) find('blocker', 'lgpl-source-missing', c.ref, `no corresponding source is recorded for ${c.name} ${c.version}`);
  }
  for (const open of record.openForRelease) find('blocker', `open-${open.id}`, 'release', open.what);
  if (unclaimed.length > 0) find('blocker', 'unclaimed-files', 'package', `${unclaimed.length} file(s) belong to no component, e.g. ${unclaimed[0]}`);

  const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return {
    arch: 'x64',
    components: [...components.values()].sort((a, b) => order(a.ref, b.ref)),
    unclaimed,
    phantom: [...components.values()].filter((c) => c.fileCount === 0 && !c.notes.some((n) => n.startsWith('Built into'))).map((c) => c.ref),
    findings: findings.sort((a, b) => order(`${a.level}${a.code}${a.component}`, `${b.level}${b.code}${b.component}`)),
    fileCount: entries.length,
  };
}
