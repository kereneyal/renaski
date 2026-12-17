import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STOCK_ICON_SHA256 } from '../brand/icon';
import { NOTICE_FILE, type RightsNoticeRecord } from '../brand/rights-notice';
import { detectLicenseText, evaluateLicense } from './licenses';
import { dataDigest } from './bundle-digest';
import { machoSlices } from './macho';
import type { Arch, Component, Finding, Inventory } from './model';
import { lgplFindings } from './lgpl-policy';
import type { LgplSources } from './lgpl-sources';
import { OPENSSL_LIBRARY, opensslPinProblems, type ObservedLibrary } from './openssl-pins';
import { MachoCanonicalError, canonicalMachoDigest } from './macho-canonical';
import { THIRD_PARTY_PREFIX, electronBound, engineCommit, entryFor, notoSansHebrewProblems, postgresBundleBound, prismaEnginesBound, type ThirdPartyEntry, type ThirdPartyIndex } from './third-party';

/*
 * The inventory of a finished macOS package (ADR 1064, P3-0): what is in it,
 * by reading it, not by trusting the lockfile. Every file is claimed by exactly
 * one component or reported as unclaimed (a component missing from the SBOM);
 * every component that claims nothing is reported as phantom. Versions come
 * from manifests, from a string the binary carries about itself, or from a file
 * name; where none of them says, the version is "unknown" and a finding says so.
 * Licences of what npm ships come from package.json; the licences of the native
 * parts are this repository's own record (`NATIVE_LIBS`, `ELECTRON_PARTS`),
 * each with the evidence it rests on, because the vendor's package ships none.
 *
 * Reads files; never runs one. Paths in the result are relative to the package
 * root with `/`, so the result names no folder of the machine that built it.
 */

const APP = 'Contents/Resources/app';
const NM = `${APP}/node_modules`;
const LICENSE_NAME = /licen[cs]e/i;
const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense)([-._].*)?$/i;

/** Electron's own licence files: the build puts them under Resources/licenses, and an Intel build of Electron also carries them at the top of Resources. */
const ELECTRON_LICENSE_FILES = ['Contents/Resources/licenses/LICENSE.electron.txt', 'Contents/Resources/licenses/LICENSES.chromium.html', 'Contents/Resources/LICENSE.electron.txt', 'Contents/Resources/LICENSES.chromium.html'];

// --- tables this repository vouches for ------------------------------------------

interface NativeLib {
  id: string;
  name: string;
  /** Matches the file names in `native/lib` (and `native/bin`) this component owns. */
  files: RegExp;
  license: string;
  supplier: string;
  source: string;
  /** A regex whose first group is the version, run on the file's bytes, or null to use the file name. */
  versionFrom?: { file: RegExp; pattern: RegExp } | 'filename';
  note?: string;
}

/** The libraries EDB's PostgreSQL 16 build for macOS carries beside the server (`/Library/PostgreSQL/16/lib`). */
const NATIVE_LIBS: readonly NativeLib[] = [
  { id: 'openssl', name: 'OpenSSL', files: /^lib(ssl|crypto)[.\d]*\.dylib$/, license: 'Apache-2.0', supplier: 'The OpenSSL Project', source: 'https://www.openssl.org/', versionFrom: { file: /^libcrypto\.3\.dylib$/, pattern: /OpenSSL (\d+\.\d+\.\d+)/ } },
  { id: 'icu', name: 'ICU', files: /^libicu(data|i18n|uc)[.\d]*\.dylib$/, license: 'ICU', supplier: 'Unicode, Inc.', source: 'https://icu.unicode.org/', versionFrom: 'filename' },
  { id: 'krb5', name: 'MIT Kerberos 5', files: /^lib(krb5|k5crypto|gssapi_krb5|krb5support|com_err)[.\d]*\.dylib$/, license: 'krb5', supplier: 'MIT', source: 'https://web.mit.edu/kerberos/', versionFrom: { file: /^libkrb5\.3\.3\.dylib$/, pattern: /krb5-(\d+\.\d+\.\d+)-final/ }, note: 'The MIT Kerberos licence is permissive (BSD-style notices) and has no SPDX identifier.' },
  { id: 'libxml2', name: 'libxml2', files: /^libxml2[.\d]*\.dylib$/, license: 'MIT', supplier: 'Daniel Veillard and contributors', source: 'https://gitlab.gnome.org/GNOME/libxml2' },
  { id: 'libedit', name: 'libedit', files: /^libedit[.\d]*\.dylib$/, license: 'BSD-3-Clause', supplier: 'NetBSD Foundation and contributors', source: 'https://thrysoee.dk/editline/' },
  { id: 'libiconv', name: 'GNU libiconv', files: /^libiconv[.\d]*\.dylib$/, license: 'LGPL-2.1-or-later', supplier: 'Free Software Foundation', source: 'https://www.gnu.org/software/libiconv/', note: 'A dynamically linked LGPL library: the person must be able to replace it, and the licence text and an offer of its source must accompany the package.' },
  { id: 'libintl', name: 'GNU gettext (libintl)', files: /^libintl[.\d]*\.dylib$/, license: 'LGPL-2.1-or-later', supplier: 'Free Software Foundation', source: 'https://www.gnu.org/software/gettext/', note: 'A dynamically linked LGPL library: same conditions as libiconv.' },
  { id: 'libuuid', name: 'libuuid', files: /^libuuid[.\d]*\.dylib$/, license: 'BSD-3-Clause', supplier: 'Theodore Ts\'o (e2fsprogs)', source: 'https://git.kernel.org/pub/scm/fs/ext2/e2fsprogs.git' },
  { id: 'zlib', name: 'zlib', files: /^libz[.\d]*\.dylib$/, license: 'Zlib', supplier: 'Jean-loup Gailly and Mark Adler', source: 'https://zlib.net/', versionFrom: 'filename' },
  { id: 'zstd', name: 'Zstandard', files: /^libzstd[.\d]*\.dylib$/, license: 'BSD-3-Clause OR GPL-2.0-only', supplier: 'Meta Platforms', source: 'https://github.com/facebook/zstd', versionFrom: 'filename', note: 'Dual licence: used under BSD-3-Clause.' },
  { id: 'lz4', name: 'LZ4', files: /^liblz4[.\d]*\.dylib$/, license: 'BSD-2-Clause', supplier: 'Yann Collet', source: 'https://github.com/lz4/lz4', versionFrom: 'filename', note: 'The library is BSD-2-Clause; the command line programs are GPL-2.0 and are not in the package.' },
];

interface ElectronPart {
  id: string;
  name: string;
  /** The package path (under Contents/) this part owns. */
  owns: RegExp;
  license: string;
  supplier: string;
  source: string;
  version?: string;
  type: Component['type'];
  note?: string;
}

/** Parts of the Electron shell that carry licences of their own. Chromium's many third-party parts are listed in LICENSES.chromium.html. */
const ELECTRON_PARTS: readonly ElectronPart[] = [
  { id: 'ffmpeg', name: 'FFmpeg (libffmpeg)', owns: /^Frameworks\/Electron Framework\.framework\/Versions\/A\/Libraries\/libffmpeg\.dylib$/, license: 'LGPL-2.1-or-later', supplier: 'FFmpeg developers, built by Chromium', source: 'https://ffmpeg.org/', type: 'library', note: 'The library says "LGPL version 2.1 or later" about itself. Dynamically loaded; its source is the Chromium/Electron one.' },
  { id: 'swiftshader', name: 'SwiftShader (Vulkan)', owns: /^Frameworks\/Electron Framework\.framework\/Versions\/A\/Libraries\/(libvk_swiftshader\.dylib|vk_swiftshader_icd\.json)$/, license: 'Apache-2.0', supplier: 'Google', source: 'https://swiftshader.googlesource.com/SwiftShader', type: 'library' },
  { id: 'squirrel', name: 'Squirrel.Mac', owns: /^Frameworks\/Squirrel\.framework\//, license: 'MIT', supplier: 'GitHub, Inc.', source: 'https://github.com/Squirrel/Squirrel.Mac', type: 'framework', note: 'Present in every Electron build for macOS; Renaski does not use it to update itself.' },
  { id: 'mantle', name: 'Mantle', owns: /^Frameworks\/Mantle\.framework\//, license: 'MIT', supplier: 'GitHub, Inc.', source: 'https://github.com/Mantle/Mantle', type: 'framework' },
  { id: 'reactiveobjc', name: 'ReactiveObjC', owns: /^Frameworks\/ReactiveObjC\.framework\//, license: 'MIT', supplier: 'ReactiveCocoa', source: 'https://github.com/ReactiveCocoa/ReactiveObjC', type: 'framework' },
];

/** Chromium and Node ride inside the Electron framework binary; their versions are read from it. */
const EMBEDDED_IN_ELECTRON: readonly { id: string; name: string; license: string; supplier: string; source: string; pattern: RegExp; note: string }[] = [
  { id: 'chromium', name: 'Chromium', license: 'BSD-3-Clause', supplier: 'The Chromium Authors', source: 'https://www.chromium.org/', pattern: /Chrome\/(\d+\.\d+\.\d+\.\d+)/, note: 'Chromium bundles many third-party components; their licences are the ones in LICENSES.chromium.html, which the package carries.' },
  { id: 'nodejs', name: 'Node.js', license: 'MIT', supplier: 'OpenJS Foundation and Node.js contributors', source: 'https://nodejs.org/', pattern: /\bv(24\.\d+\.\d+)\b/, note: "Node's bundled dependencies (V8, OpenSSL, ICU, zlib and others) carry their own licences, listed in Node's LICENSE." },
];

/** The version string a statically linked OpenSSL carries about itself ("OpenSSL <version> <day> <Mon> <year>"); the date keeps it from matching a mention. */
const PRISMA_OPENSSL = /OpenSSL (\d+\.\d+\.\d+) \d{1,2} [A-Z][a-z]{2} \d{4}\0/;

/** Icons a build gets when it is given none: known by hash, so the report can say the app has no icon of its own. */
const STOCK_ICONS = new Map<string, { name: string; version: string }>([[STOCK_ICON_SHA256, { name: 'electron-builder default icon', version: '26.18.1' }]]);

// --- helpers ---------------------------------------------------------------------

const rel = (root: string, file: string): string => path.relative(root, file).split(path.sep).join('/');

export interface Entry {
  path: string;
  abs: string;
  link: boolean;
}

export function listEntries(root: string): Entry[] {
  const out: Entry[] = [];
  const visit = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isSymbolicLink()) out.push({ path: rel(root, abs), abs, link: true });
      else if (e.isDirectory()) visit(abs);
      else if (e.isFile()) out.push({ path: rel(root, abs), abs, link: false });
    }
  };
  visit(root);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function readHead(abs: string, bytes: number): Buffer {
  const fd = fs.openSync(abs, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

export function firstMatch(abs: string, pattern: RegExp): string | null {
  const text = fs.readFileSync(abs).toString('latin1');
  return pattern.exec(text)?.[1] ?? null;
}

function archOfSlices(slices: string[] | null): Arch {
  if (!slices) return 'any';
  const s = slices.filter((x) => x !== 'other');
  if (s.includes('arm64') && s.includes('x86_64')) return 'universal';
  return s.includes('arm64') ? 'arm64' : s.includes('x86_64') ? 'x64' : 'any';
}

export function purlNpm(name: string, version: string): string {
  const scoped = name.startsWith('@') ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${scoped}@${version}`;
}

export interface PackageJson {
  name?: string;
  version?: string;
  license?: unknown;
  licenses?: unknown;
  author?: unknown;
  repository?: unknown;
  homepage?: string;
}

export function licenseOf(pkg: PackageJson): string {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license && typeof pkg.license === 'object' && typeof (pkg.license as { type?: unknown }).type === 'string') return (pkg.license as { type: string }).type;
  if (Array.isArray(pkg.licenses)) {
    const ids = pkg.licenses.map((l) => (l && typeof l === 'object' ? String((l as { type?: unknown }).type ?? '') : '')).filter(Boolean);
    if (ids.length) return ids.length === 1 ? ids[0]! : `(${ids.join(' OR ')})`;
  }
  return '';
}

export function authorOf(pkg: PackageJson): string {
  const a = pkg.author;
  if (typeof a === 'string') return a.replace(/\s*[<(].*$/, '').trim();
  if (a && typeof a === 'object' && typeof (a as { name?: unknown }).name === 'string') return (a as { name: string }).name;
  return '';
}

export function sourceOf(pkg: PackageJson): string {
  const r = pkg.repository;
  const url = typeof r === 'string' ? r : r && typeof r === 'object' ? String((r as { url?: unknown }).url ?? '') : '';
  return (url || pkg.homepage || '').replace(/^git\+/, '').replace(/\.git$/, '');
}

// --- the inventory ----------------------------------------------------------------

export interface InventoryOptions {
  /** The architecture the build was made for. */
  arch: 'arm64' | 'x64';
  /** The record of the native components' licence texts and versions (`third-party/licenses/index.json`); without it they stay unresolved. */
  thirdParty?: ThirdPartyIndex;
  /** The SHA-256 of the application icon the owner approved (`desktop/icon/icon.json`, when `iconRecordProblems` finds nothing). */
  approvedIconSha256?: string;
  /** The owner's rights notice, already verified against the icon (`brand/icon-io.ts`); only then is the icon's review closed. */
  iconRights?: RightsNoticeRecord;
  /** The pinned corresponding source of the LGPL libraries (`third-party/lgpl-sources.json`): a library whose version is not the one pinned stops the build. */
  lgplSources?: LgplSources;
}

type NewComponent = Omit<Component, 'resolution' | 'correspondingSource'> & Partial<Pick<Component, 'resolution' | 'correspondingSource'>>;

/** One OpenSSL library as the pin check reads it: its bytes' digest, and its canonical digest when the file is a library the check accepts. */
function observeLibrary(file: string, bytes: Buffer): ObservedLibrary {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  try {
    return { file, sha256, canonical: canonicalMachoDigest(bytes).sha256 };
  } catch (e) {
    if (e instanceof MachoCanonicalError) return { file, sha256, canonical: null, refusal: e.message };
    throw e;
  }
}

/** Every OpenSSL library under a folder, by file name and the digest of its bytes (every copy, wherever it sits). */
export function opensslLibrariesUnder(dir: string): ObservedLibrary[] {
  const out: ObservedLibrary[] = [];
  const walk = (d: string): void => {
    for (const name of fs.readdirSync(d).sort()) {
      const abs = path.join(d, name);
      const st = fs.statSync(abs);
      if (st.isDirectory()) walk(abs);
      else if (st.isFile() && OPENSSL_LIBRARY.test(name)) out.push(observeLibrary(name, fs.readFileSync(abs)));
    }
  };
  walk(dir);
  return out;
}

export function buildInventory(root: string, options: InventoryOptions): Inventory {
  const entries = listEntries(root);
  const findings: Finding[] = [];
  const components = new Map<string, Component>();
  const claims = new Map<string, string>(); // file path -> component ref
  const ignored = new Set<string>();

  const add = (c: NewComponent): Component => {
    const full: Component = { resolution: 'exact', correspondingSource: [], ...c };
    components.set(full.ref, full);
    return full;
  };
  const index = options.thirdParty;
  /** What the record says about a native part, applied to the component being made. */
  const recorded = (entry: ThirdPartyEntry | undefined, bound: boolean): { version?: string; resolution: Component['resolution']; licenseFiles: string[]; correspondingSource: string[]; evidence?: Component['evidence']; note?: string } => {
    if (!entry || !bound) return { resolution: index && entry ? 'unbound' : 'unresolved', licenseFiles: [], correspondingSource: [] };
    return {
      version: entry.version === 'unknown' ? undefined : entry.version,
      resolution: entry.resolution,
      licenseFiles: entry.files.map((f) => `${THIRD_PARTY_PREFIX}${f}`),
      correspondingSource: entry.correspondingSource,
      evidence: 'third-party-record',
      note: `Version and licence text from third-party/licenses/index.json (${entry.resolution}): ${entry.versionEvidence}.${entry.textStable ? ` Licence text identical across releases: ${entry.textStable}.` : ''}`,
    };
  };
  const claim = (entry: Entry, ref: string): void => {
    claims.set(entry.path, ref);
  };
  const find = (level: Finding['level'], code: string, component: string, message: string): void => void findings.push({ level, code, component, message });

  // The application itself.
  const rootPkgPath = path.join(root, APP, 'package.json');
  if (!fs.existsSync(rootPkgPath)) throw new Error(`not a Renaski package: ${APP}/package.json is missing`);
  const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')) as PackageJson & { renaskiDesktop?: { channel?: string } };
  const appRef = `app:${rootPkg.name}@${rootPkg.version}`;
  add({
    ref: appRef, type: 'application', name: rootPkg.name ?? 'renaski', version: rootPkg.version ?? '0.0.0', purl: `pkg:generic/${rootPkg.name}@${rootPkg.version}`, arch: 'any',
    license: evaluateLicense(licenseOf(rootPkg)), supplier: authorOf(rootPkg), source: sourceOf(rootPkg), evidence: 'package.json',
    licenseFiles: [], paths: [APP], binaries: [], fileCount: 0, notes: ['Renaski itself: a fork of ApplyPack (MIT); see THIRD_PARTY_NOTICES.md.'],
  });

  // Assets and vendored files inside the application, each with the licence its own folder documents.
  const assetRefs: { re: RegExp; ref: string }[] = [];
  const asset = (ref: string, re: RegExp, c: Omit<Component, 'ref' | 'purl' | 'evidence' | 'fileCount' | 'paths' | 'binaries' | 'resolution' | 'correspondingSource'> & { purl?: string }): void => {
    add({ ...c, ref, purl: c.purl ?? `pkg:generic/${c.name.toLowerCase().replace(/\s+/g, '-')}@${c.version}`, evidence: 'repository', fileCount: 0, paths: [], binaries: [] });
    assetRefs.push({ re, ref });
  };
  asset('asset:liberation-sans', new RegExp(`^${APP}/(src|dist)/resume/fonts/`), { type: 'data', name: 'Liberation Sans', version: '2.1.5', arch: 'any', license: evaluateLicense('OFL-1.1'), supplier: 'Red Hat, Inc. (Liberation Fonts)', source: 'https://github.com/liberationfonts/liberation-fonts', licenseFiles: [], notes: ['Regular and Bold, embedded in the clean resume PDF; licence text: LICENSE-liberation.txt.'] });
  // Quantum Sphinx Unit D: the bundled Hebrew web font, attributed to its own OFL component (provenance: docs/brand/quantum-sphinx/HEBREW_FONT_INTAKE.md).
  asset('asset:noto-sans-hebrew', new RegExp(`^${APP}/src/web/public/fonts/noto-sans-hebrew/`), { type: 'data', name: 'Noto Sans Hebrew', version: '3.001', arch: 'any', license: evaluateLicense('OFL-1.1'), supplier: 'The Noto Project Authors (Google)', source: 'https://github.com/notofonts/hebrew', licenseFiles: [], notes: ['Variable TTF byte-identical to notofonts/hebrew NotoSansHebrew-v3.001 (google/fonts b78f4577), plus its unsubset WOFF2 conversion; licence text: src/web/public/fonts/noto-sans-hebrew/OFL.txt.'] });
  asset('asset:lucide', new RegExp(`^${APP}/src/web/LICENSE-lucide\\.txt$`), { type: 'data', name: 'Lucide icons', version: 'unknown', arch: 'any', license: evaluateLicense('ISC'), supplier: 'Lucide Contributors; portions Cole Bemis (Feather, MIT)', source: 'https://lucide.dev', licenseFiles: [], notes: ['Icon paths copied into src/web/icons.tsx; the version copied is not recorded. Feather portions are MIT, named in the licence file.'] });
  asset('asset:docx-preview', new RegExp(`^${APP}/src/web/public/vendor/(docx-preview\\.min\\.js|LICENSE-docx-preview\\.txt)$`), { type: 'library', name: 'docx-preview', version: '0.4.1', arch: 'any', license: evaluateLicense('Apache-2.0'), supplier: 'Volodymyr Baydalka', source: 'https://github.com/VolodymyrBaydalka/docxjs', licenseFiles: [], notes: ['Vendored, byte for byte, with its hash pinned in src/web/vendor.test.ts.'] });
  asset('asset:jszip-browser', new RegExp(`^${APP}/src/web/public/vendor/(jszip\\.min\\.js|LICENSE-jszip\\.md)$`), { type: 'library', name: 'JSZip (browser build)', version: '3.10.2', arch: 'any', license: evaluateLicense('MIT'), supplier: 'Stuart Knightley and contributors', source: 'https://github.com/Stuk/jszip', licenseFiles: [], notes: ['Vendored; JSZip is MIT or GPL-3.0-or-later and is used under MIT (LICENSE-jszip.md).'] });
  const iconFile = path.join(root, 'Contents/Resources/icon.icns');
  const iconHash = fs.existsSync(iconFile) ? createHash('sha256').update(fs.readFileSync(iconFile)).digest('hex') : '';
  const stockIcon = STOCK_ICONS.get(iconHash);
  const ownIcon = !stockIcon && iconHash !== '' && iconHash === options.approvedIconSha256;
  asset('asset:app-icon', new RegExp(`^Contents/Resources/icon\\.icns$`), ownIcon
    ? { type: 'data', name: 'Renaski application icon', version: iconHash.slice(0, 12), arch: 'any', license: evaluateLicense('LicenseRef-Renaski-Owner-Declared'), supplier: 'kereneyal (owner of the Renaski mark)', source: 'desktop/icon/Renaski.icns, drawn from src/web/public/renaski-mark.png', licenseFiles: [], notes: ['The Renaski mark on the approved tile, drawn by src/brand/icon-render.ts and bound by digest in desktop/icon/icon.json. Its use as the application icon in distributed releases is the owner\'s declaration in renaski-mark.source.md (2026-12-01), not a licence; it makes no trademark claim.'] }
    : stockIcon
    ? { type: 'data', name: stockIcon.name, version: stockIcon.version, arch: 'any', license: evaluateLicense('MIT'), supplier: 'electron-builder contributors', source: 'https://github.com/electron-userland/electron-builder', licenseFiles: [], notes: ['This is electron-builder\'s stock icon: the build was given no icon of its own. It is not Renaski\'s brand and must be replaced before any distribution.'] }
    : { type: 'data', name: 'Application icon', version: String(rootPkg.version), arch: 'any', license: evaluateLicense(''), supplier: '', source: '', licenseFiles: [], notes: ['An icon of unknown origin: its author and licence must be recorded by whoever supplied it.'] });

  // npm packages, any depth.
  const npmDirs = new Map<string, string>(); // dir (relative) -> ref
  const walkNm = (dirRel: string): void => {
    const dirAbs = path.join(root, dirRel);
    if (!fs.existsSync(dirAbs)) return;
    for (const name of fs.readdirSync(dirAbs).sort()) {
      if (name.startsWith('.')) continue;
      const abs = path.join(dirAbs, name);
      const lst = fs.lstatSync(abs);
      if (lst.isSymbolicLink() || !lst.isDirectory()) continue;
      const pkgDirs = name.startsWith('@') ? fs.readdirSync(abs).sort().map((s) => `${dirRel}/${name}/${s}`) : [`${dirRel}/${name}`];
      for (const dir of pkgDirs) {
        const pj = path.join(root, dir, 'package.json');
        if (!fs.existsSync(pj)) continue;
        const pkg = JSON.parse(fs.readFileSync(pj, 'utf8')) as PackageJson;
        if (!pkg.name || !pkg.version) {
          find('review', 'package-without-identity', dir, 'a package.json with no name or no version');
          continue;
        }
        const ref = `npm:${dir.slice(NM.length + 1)}@${pkg.version}`;
        const files = fs.readdirSync(path.join(root, dir)).filter((n) => LICENSE_FILE.test(n)).map((n) => `${dir}/${n}`);
        const declared = licenseOf(pkg);
        const notes: string[] = [];
        let license = declared;
        if (!declared) {
          // A manifest with no licence: the licence file's own words may still say which.
          const detected = files.map((f) => detectLicenseText(fs.readFileSync(path.join(root, f), 'utf8'))).find(Boolean);
          if (detected) {
            license = detected;
            notes.push(`package.json declares no licence; the licence file's text is ${detected}.`);
          }
        }
        add({
          ref, type: 'library', name: pkg.name, version: pkg.version, purl: purlNpm(pkg.name, pkg.version), arch: 'any',
          license: evaluateLicense(license), supplier: authorOf(pkg), source: sourceOf(pkg), evidence: 'package.json',
          licenseFiles: files, paths: [dir], binaries: [], fileCount: 0, notes,
        });
        npmDirs.set(dir, ref);
        walkNm(`${dir}/node_modules`);
      }
    }
  };
  walkNm(NM);

  // Native parts that ride inside npm packages.
  const nativeByFile = new Map<string, string>();
  const embeddedPg = [...npmDirs.keys()].filter((d) => /\/@embedded-postgres\/[^/]+$/.test(d));
  for (const pgDir of embeddedPg) {
    const wrapperRef = npmDirs.get(pgDir)!;
    const wrapper = components.get(wrapperRef)!;
    const digest = fs.existsSync(path.join(root, pgDir, 'native')) ? dataDigest(path.join(root, pgDir, 'native')).sha256 : '';
    const bound = Boolean(index) && postgresBundleBound(index!, wrapper.name, wrapper.version, digest);
    if (index && !bound) find('blocker', 'native-bundle-unbound', wrapper.ref, `the Postgres bundle (${wrapper.name}@${wrapper.version}) is not the one third-party/licenses/index.json describes (its data files differ or it is not listed): its libraries get no resolved version or licence text`);
    const pgVersion = (() => {
      const bin = path.join(root, pgDir, 'native', 'bin', 'postgres');
      return fs.existsSync(bin) ? firstMatch(bin, /PostgreSQL (16\.\d+)/) : null;
    })();
    const pgRec = recorded(index ? entryFor(index, 'postgresql') : undefined, bound && index !== undefined && entryFor(index, 'postgresql')?.version === pgVersion);
    const pgRef = `native:postgresql@${pgVersion ?? 'unknown'}`;
    const binSlices = (() => {
      const bin = path.join(root, pgDir, 'native', 'bin', 'postgres');
      return fs.existsSync(bin) ? machoSlices(readHead(bin, 64)) : null;
    })();
    add({
      ref: pgRef, type: 'application', name: 'PostgreSQL', version: pgVersion ?? 'unknown', purl: `pkg:generic/postgresql@${pgVersion ?? 'unknown'}`, arch: archOfSlices(binSlices),
      license: evaluateLicense('PostgreSQL'), supplier: 'PostgreSQL Global Development Group, built and signed by EDB', source: 'https://www.postgresql.org/', evidence: pgRec.evidence ?? 'binary-string',
      licenseFiles: pgRec.licenseFiles, paths: [`${pgDir}/native`], binaries: [], fileCount: 0, resolution: pgVersion ? 'exact' : 'unresolved',
      notes: [`The server, initdb, pg_ctl, libpq and the extension files are in the npm package ${wrapper.name}@${wrapper.version} itself (pinned by package-lock.json's integrity hash): the build for macOS signed by EDB (install name /Library/PostgreSQL/16). The package's own licence (MIT) covers its wrapper code, not these files.`, ...(pgRec.note ? [pgRec.note] : [])],
    });
    if (!pgVersion) find('review', 'version-unknown', pgRef, 'the PostgreSQL version could not be read from the server binary');
    // The OpenSSL libraries the package carries are the ones the record pins, and no other: a copy the review does not name is refused.
    const pins = index?.bindings.postgresBundle.payloadLibraries;
    const nativeDir = path.join(root, pgDir, 'native');
    if (pins && fs.existsSync(nativeDir)) for (const p of opensslPinProblems(pins, opensslLibrariesUnder(nativeDir))) find('blocker', 'openssl-pin', pgRef, p);
    const libDir = path.join(root, pgDir, 'native', 'lib');
    if (fs.existsSync(libDir)) {
      for (const lib of NATIVE_LIBS) {
        const names = fs.readdirSync(libDir).filter((n) => lib.files.test(n)).sort();
        if (names.length === 0) continue;
        let version = 'unknown';
        let evidence: Component['evidence'] = 'pinned-record';
        if (lib.versionFrom === 'filename') {
          const m = names.map((n) => /\.(\d+\.\d+(?:\.\d+)?)\.dylib$/.exec(n)?.[1]).find(Boolean);
          if (m) {
            version = m;
            evidence = 'file-name';
          }
        } else if (lib.versionFrom) {
          const f = names.find((n) => lib.versionFrom !== 'filename' && (lib.versionFrom as { file: RegExp }).file.test(n));
          const v = f ? firstMatch(path.join(libDir, f), (lib.versionFrom as { pattern: RegExp }).pattern) : null;
          if (v) {
            version = v;
            evidence = 'binary-string';
          }
        }
        const entry = index ? entryFor(index, lib.id) : undefined;
        // A version read from the binary must agree with the record, or the record is not used for it.
        const rec = recorded(entry, bound && Boolean(entry) && (version === 'unknown' || entry!.version === version || entry!.resolution !== 'exact' || version.startsWith(entry!.version)));
        if (rec.version) {
          version = rec.version;
          if (rec.evidence && evidence === 'pinned-record') evidence = rec.evidence;
        }
        const slices = machoSlices(readHead(path.join(libDir, names[0]!), 64));
        const ref = `native:${lib.id}@${version}`;
        add({
          ref, type: 'library', name: lib.name, version, purl: `pkg:generic/${lib.id}@${version}`, arch: archOfSlices(slices), license: evaluateLicense(lib.license), supplier: lib.supplier, source: lib.source, evidence,
          licenseFiles: rec.licenseFiles, paths: names.map((n) => `${pgDir}/native/lib/${n}`), binaries: [], fileCount: 0, resolution: bound && entry ? rec.resolution : version === 'unknown' ? (index ? 'unbound' : 'unresolved') : 'exact',
          correspondingSource: rec.correspondingSource,
          notes: [...(lib.note ? [lib.note] : []), ...(rec.note ? [rec.note] : ['The package ships no licence text for this library; the licence is asserted from the upstream project.'])],
        });
        for (const n of names) nativeByFile.set(`${pgDir}/native/lib/${n}`, ref);
        if (version === 'unknown') find('review', 'version-unknown', ref, 'the version cannot be read from the file name or the binary');
      }
    }
    nativeByFile.set(`${pgDir}/native`, pgRef); // the rest of native/ is PostgreSQL's own
  }

  // Prisma's engines: the engine commit is the version @prisma/engines-version names. A desktop payload carries neither
  // that package nor @prisma/engines (ADR 1069): there the generated client states the commit it was made for, and the
  // record's engines version is used only when its commit is that one.
  let engineVersionFrom: Component['evidence'] = 'pinned-record';
  const engineVersion = (() => {
    const dir = [...npmDirs.keys()].find((d) => d.endsWith('/@prisma/engines-version'));
    if (dir) engineVersionFrom = 'package.json';
    if (dir) return (JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8')) as PackageJson).version ?? null;
    const client = entries.find((e) => /(?:^|\/)node_modules\/\.prisma\/client\/index\.js$/.test(e.path) && !e.link);
    const commit = client ? /"engineVersion":\s*"([0-9a-f]{40})"/.exec(fs.readFileSync(client.abs, 'utf8'))?.[1] ?? null : null;
    if (!commit) return null;
    engineVersionFrom = 'third-party-record';
    const recordedVersion = index?.bindings.prismaEngines?.enginesVersion;
    return recordedVersion && engineCommit(recordedVersion) === commit ? recordedVersion : commit;
  })();
  const enginesLicense = (() => {
    // @prisma/engines' own text, or — once it has left the payload — @prisma/client's, the same Apache-2.0 from the same project.
    for (const name of ['/@prisma/engines', '/@prisma/client']) {
      const dir = [...npmDirs.keys()].find((d) => d.endsWith(name));
      if (dir && fs.existsSync(path.join(root, dir, 'LICENSE'))) return [`${dir}/LICENSE`];
    }
    return [];
  })();
  const embeddedOpenSsl = new Map<string, Entry[]>();
  for (const [id, name, re] of [
    ['prisma-query-engine', 'Prisma query engine', /\/(libquery_engine-[^/]+\.(dylib|so)\.node|query_engine-[^/]+\.dll\.node)$/],
    ['prisma-schema-engine', 'Prisma schema engine', /\/schema-engine-[^/]+$/],
  ] as const) {
    const files = entries.filter((e) => re.test(e.path) && !e.link);
    if (files.length === 0) continue;
    const ref = `native:${id}@${engineVersion ?? 'unknown'}`;
    add({
      ref, type: 'library', name, version: engineVersion ?? 'unknown', purl: `pkg:generic/${id}@${engineVersion ?? 'unknown'}`, arch: archOfSlices(machoSlices(readHead(files[0]!.abs, 64))), license: evaluateLicense('Apache-2.0'),
      supplier: 'Prisma Data, Inc.', source: 'https://github.com/prisma/prisma-engines', evidence: engineVersionFrom, licenseFiles: enginesLicense, paths: files.map((e) => e.path), binaries: [], fileCount: 0,
      notes: ["Downloaded at install time for the build's platform and copied into the generated client (and, outside the desktop payload, @prisma/engines and prisma). The version is that of @prisma/engines-version, or the record's when the generated client names the same engine commit; the licence file is @prisma/engines' or @prisma/client's, both Prisma's Apache-2.0."],
    });
    for (const e of files) nativeByFile.set(e.path, ref);
    // The engines link a vendored OpenSSL statically (openssl-src, for the MSSQL driver's TLS): a copy of its own, apart from EDB's.
    for (const e of files) {
      const v = firstMatch(e.abs, PRISMA_OPENSSL);
      if (v) embeddedOpenSsl.set(v, [...(embeddedOpenSsl.get(v) ?? []), e]);
    }
  }
  // Its licence text is OpenSSL's own, from the record, and only for the engines the record describes: the engines version, the commit every engine
  // binary carries, and the OpenSSL version the binaries state. Prisma's Apache-2.0 text is not OpenSSL's notice.
  const commit = engineVersion ? engineCommit(engineVersion) : null;
  const engineFiles = [...nativeByFile.keys()].filter((p) => /\/(libquery_engine-|query_engine-|schema-engine-)[^/]+$/.test(p));
  const carriesCommit = commit !== null && engineFiles.length > 0 && engineFiles.every((p) => fs.readFileSync(path.join(root, p)).includes(commit, 0, 'latin1'));
  for (const [version, files] of embeddedOpenSsl) {
    const ref = `native:openssl-in-prisma-engines@${version}`;
    const entry = index ? entryFor(index, 'openssl-in-prisma-engines') : undefined;
    const rec = recorded(entry, Boolean(index) && prismaEnginesBound(index!, engineVersion, carriesCommit) && entry?.version === version);
    const where = [...new Set(files.map((f) => f.path.split('/').pop()))].sort().join(', ');
    add({
      ref, type: 'library', name: 'OpenSSL (in the Prisma engines)', version, purl: `pkg:generic/openssl@${version}`, arch: archOfSlices(machoSlices(readHead(files[0]!.abs, 64))), license: evaluateLicense(entry?.license ?? 'Apache-2.0'),
      resolution: rec.evidence ? rec.resolution : index && entry ? 'unbound' : 'exact',
      supplier: 'The OpenSSL Project', source: 'https://www.openssl.org/', evidence: 'binary-string', licenseFiles: rec.licenseFiles, correspondingSource: rec.correspondingSource, paths: [], binaries: [], fileCount: 0,
      notes: [
        `Statically linked into ${where}; the version is the string the library carries about itself.`,
        rec.note ?? `No recorded licence text applies: the record in third-party/licenses/index.json does not describe these engines (engines ${engineVersion ?? 'unknown'}, commit ${carriesCommit ? 'carried' : 'not carried by every engine'}). Prisma's own Apache-2.0 text is not OpenSSL's notice.`,
      ],
    });
    find('review', 'embedded-copy', ref, 'a second, statically linked copy of a library the package also ships: its vulnerabilities and licence notice are reviewed apart from the bundled one');
  }

  // Electron and what it carries.
  const electronPlist = path.join(root, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist');
  const electronBin = path.join(root, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework');
  const electronVersion = fs.existsSync(electronPlist) ? /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(fs.readFileSync(electronPlist, 'utf8'))?.[1] ?? 'unknown' : 'unknown';
  const electronRef = `native:electron@${electronVersion}`;
  const electronSlices = fs.existsSync(electronBin) ? machoSlices(readHead(electronBin, 64)) : null;
  const hasElectron = fs.existsSync(electronBin);
  if (hasElectron) {
    add({
      ref: electronRef, type: 'framework', name: 'Electron', version: electronVersion, purl: `pkg:generic/electron@${electronVersion}`, arch: archOfSlices(electronSlices), license: evaluateLicense('MIT'),
      supplier: 'OpenJS Foundation and Electron contributors', source: 'https://www.electronjs.org/', evidence: 'binary-string', licenseFiles: ELECTRON_LICENSE_FILES.filter((f) => fs.existsSync(path.join(root, f))),
      paths: ['Contents/Frameworks/Electron Framework.framework', 'Contents/MacOS'], binaries: [], fileCount: 0, notes: ['The helper apps (GPU, Plugin, Renderer) and the main executable are Electron\'s binaries under the product name.'],
    });
    const chromiumNotices = ELECTRON_LICENSE_FILES.find((f) => f.endsWith('.html') && fs.existsSync(path.join(root, f))) ?? 'Contents/Resources/licenses/LICENSES.chromium.html';
    const chromiumText = fs.existsSync(path.join(root, chromiumNotices)) ? fs.readFileSync(path.join(root, chromiumNotices), 'utf8').toLowerCase() : '';
    const coveredByChromium = (name: string): string[] => (chromiumText.includes(name.toLowerCase()) ? [chromiumNotices] : []);
    for (const part of ELECTRON_PARTS) {
      if (!entries.some((e) => part.owns.test(e.path.replace(/^Contents\//, '')))) continue;
      let version = part.version ?? 'unknown';
      let evidence: Component['evidence'] = 'pinned-record';
      if (part.id === 'ffmpeg') {
        // Printable ASCII only: in the binary the version is followed by NUL padding and table bytes, which `\S` would take in.
        const v = firstMatch(path.join(root, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib'), /FFmpeg version ([\x21-\x7e]+)/);
        if (v) {
          version = v;
          evidence = 'binary-string';
        }
      }
      if (part.id === 'reactiveobjc') {
        const plist = path.join(root, 'Contents/Frameworks/ReactiveObjC.framework/Resources/Info.plist');
        const v = fs.existsSync(plist) ? /CFBundleShortVersionString<\/key>\s*<string>([^<]+)</.exec(fs.readFileSync(plist, 'latin1'))?.[1] : undefined;
        if (v) {
          version = v;
          evidence = 'package.json';
        }
      }
      const entry = index ? entryFor(index, part.id) : undefined;
      const rec = recorded(entry, Boolean(index) && electronBound(index!, electronVersion) && Boolean(entry));
      if (rec.version && version === 'unknown') {
        version = rec.version;
        evidence = 'third-party-record';
      }
      add({
        ref: `native:${part.id}`, type: part.type, name: part.name, version, purl: `pkg:generic/${part.id}@${version}`, arch: archOfSlices(electronSlices), license: evaluateLicense(part.license), supplier: part.supplier, source: part.source,
        evidence, licenseFiles: [...new Set([...rec.licenseFiles, ...coveredByChromium(part.id === 'swiftshader' ? 'swiftshader' : part.id === 'squirrel' ? 'squirrel' : part.id === 'ffmpeg' ? 'ffmpeg' : part.name)])], paths: [], binaries: [], fileCount: 0,
        resolution: entry && rec.licenseFiles.length + rec.correspondingSource.length >= 0 && Boolean(index) && electronBound(index!, electronVersion) ? rec.resolution : version === 'unknown' ? 'unresolved' : 'exact',
        correspondingSource: rec.correspondingSource, notes: [...(part.note ? [part.note] : []), ...(rec.note ? [rec.note] : [])],
      });
      if (version === 'unknown') find('review', 'version-unknown', `native:${part.id}`, 'the version is not recorded in the package');
    }
    for (const e of EMBEDDED_IN_ELECTRON) {
      const v = firstMatch(electronBin, e.pattern);
      add({
        ref: `native:${e.id}@${v ?? 'unknown'}`, type: 'library', name: e.name, version: v ?? 'unknown', purl: `pkg:generic/${e.id}@${v ?? 'unknown'}`, arch: archOfSlices(electronSlices), license: evaluateLicense(e.license), supplier: e.supplier, source: e.source,
        evidence: v ? 'binary-string' : 'pinned-record', licenseFiles: coveredByChromium(e.id === 'nodejs' ? 'Node.js' : e.name), paths: [], binaries: [], fileCount: 0, notes: [`Built into the Electron framework binary. ${e.note}`],
      });
      if (!v) find('review', 'version-unknown', e.id, 'the version cannot be read from the Electron framework');
    }
  }

  // Claim every file.
  const npmDirList = [...npmDirs.keys()].sort((a, b) => b.length - a.length);
  const owner = (e: Entry): string | null => {
    const p = e.path;
    if (/(^|\/)_CodeSignature\//.test(p) || p === 'Contents/PkgInfo') return 'ignore';
    for (const a of assetRefs) if (a.re.test(p)) return a.ref;
    const exactNative = nativeByFile.get(p);
    if (exactNative) return exactNative;
    if (p.startsWith(`${NM}/`)) {
      if (p.startsWith(`${NM}/.bin/`) || p === `${NM}/.package-lock.json`) return appRef;
      if (p.startsWith(`${NM}/.prisma/`)) return npmDirs.get(`${NM}/@prisma/client`) ?? null;
      for (const d of npmDirList) if (p.startsWith(`${d}/`)) {
        for (const [prefix, ref] of nativeByFile) if (prefix.endsWith('/native') && p.startsWith(`${prefix}/`)) return ref;
        return npmDirs.get(d)!;
      }
      return null;
    }
    if (p === 'Contents/Resources/licenses/THIRD_PARTY_NOTICES.txt') return appRef;
    if (p.startsWith(`${APP}/`) || p === APP) return appRef;
    if (p.startsWith('Contents/Frameworks/') || p.startsWith('Contents/MacOS/') || p === 'Contents/Info.plist' || p.startsWith('Contents/Resources/licenses/') || ELECTRON_LICENSE_FILES.includes(p)) {
      for (const part of ELECTRON_PARTS) if (part.owns.test(p.replace(/^Contents\//, ''))) return `native:${part.id}`;
      return hasElectron ? electronRef : null;
    }
    return null;
  };
  const unclaimed: string[] = [];
  for (const e of entries) {
    const o = owner(e);
    if (o === 'ignore') {
      ignored.add(e.path);
      continue;
    }
    if (o === null || !components.has(o)) unclaimed.push(e.path);
    else claim(e, o);
  }
  for (const [file, ref] of claims) {
    const c = components.get(ref)!;
    c.fileCount += 1;
    if (ref.startsWith('asset:') && LICENSE_NAME.test(path.posix.basename(file)) && !c.licenseFiles.includes(file)) c.licenseFiles.push(file);
    if (ref.startsWith('app:') && file === `${APP}/LICENSE`) c.licenseFiles.push(file);
  }

  // The Noto Sans Hebrew web font: its licence text comes from the record (third-party/licenses), and only when every
  // file of its folder is the one the record binds by SHA-256. Its own OFL.txt is not named like a licence file, so
  // without the record it would ship with no notice; any other file, digest or a missing licence stops the build.
  const noto = components.get('asset:noto-sans-hebrew');
  if (noto && noto.fileCount > 0) {
    const folder = `${APP}/src/web/public/fonts/noto-sans-hebrew/`;
    const shipped = Object.fromEntries(
      entries.filter((e) => !e.link && claims.get(e.path) === noto.ref).map((e) => [e.path.startsWith(folder) ? e.path.slice(folder.length) : e.path, createHash('sha256').update(fs.readFileSync(e.abs)).digest('hex')]),
    );
    const problems = index ? notoSansHebrewProblems(index, shipped) : ['no third-party record was given to the inventory'];
    const entry = index?.bindings.notoSansHebrew ? entryFor(index, index.bindings.notoSansHebrew.component) : undefined;
    if (problems.length === 0 && entry) {
      noto.licenseFiles = entry.files.map((f) => `${THIRD_PARTY_PREFIX}${f}`);
      noto.notes.push(`Licence text from third-party/licenses/index.json (${entry.id}, ${entry.sourceRef}); every font file bound by SHA-256.`);
    } else {
      noto.licenseFiles = [];
      find('blocker', 'asset-unbound', noto.ref, `Noto Sans Hebrew is not the font the record binds, so it has no licence text: ${problems.join('; ')}`);
    }
  }

  // Native files anywhere that no native component named: found by their bytes, never by their extension.
  for (const e of entries) {
    const ref = claims.get(e.path);
    if (!ref || e.link || ref.startsWith('asset:')) continue;
    let slices: string[] | null = null;
    try {
      slices = machoSlices(readHead(e.abs, 64));
    } catch {
      slices = null;
    }
    if (!slices) continue;
    const c = components.get(ref)!;
    c.binaries.push(`${e.path} (${slices.join(', ')})`);
    if (ref.startsWith('npm:') || ref.startsWith('app:')) find('review', 'native-binary-in-package', ref, `a native file the inventory has no component for: ${e.path} (${slices.join(', ')})`);
  }
  for (const c of components.values()) c.binaries.sort();

  // Findings.
  if (components.has('asset:app-icon')) {
    const rightsBound = ownIcon && options.iconRights !== undefined && options.iconRights.boundTo === iconHash;
    if (stockIcon) find('blocker', 'stock-icon', 'asset:app-icon', "the app carries electron-builder's stock icon: Renaski has no icon of its own in the package");
    else if (ownIcon && rightsBound) {
      const c = components.get('asset:app-icon')!;
      c.notes.push(`owner's rights notice: ${NOTICE_FILE} (SHA-256 ${options.iconRights!.sha256}), bound to this icon (SHA-256 ${iconHash}); scope: ${options.iconRights!.scope}`);
    } else if (ownIcon) find('review', 'icon-owner-declared', 'asset:app-icon', options.iconRights === undefined ? "the icon is Renaski's own, but its owner's rights notice does not verify against it (desktop/icon/icon.json: rightsNotice)" : "the owner's rights notice is bound to a different icon than the one in the package");
    else find('review', 'icon-provenance', 'asset:app-icon', 'the icon is not a known stock icon: its author and licence are not recorded anywhere in the package');
  }
  const phantom = [...components.values()].filter((c) => c.fileCount === 0 && !c.notes.some((n) => n.startsWith('Built into the Electron framework'))).map((c) => c.ref);
  for (const ref of phantom) find('review', 'component-without-files', ref, 'the component claims no file in the package');
  for (const c of components.values()) {
    const where = c.ref;
    if (c.license.status === 'denied') find('blocker', 'license-denied', where, `${c.license.expression}: ${c.license.reason}`);
    else if (c.license.status === 'unknown') find('blocker', 'license-unknown', where, c.license.reason || 'the licence is unknown');
    else if (c.license.status === 'review') find('review', 'license-review', where, `${c.license.expression}: ${c.license.reason}`);
    if (c.evidence !== 'repository' && c.type !== 'application' && c.licenseFiles.length === 0 && c.ref.startsWith('npm:')) find('review', 'license-text-missing', where, 'the package declares a licence but ships no licence file; the notice has to be reconstructed from the SPDX text and the package author');
    if (c.ref.startsWith('native:') && c.licenseFiles.length === 0 && !['native:electron', 'native:chromium', 'native:nodejs'].some((p) => c.ref.startsWith(p))) find('blocker', 'native-license-text-missing', where, 'a native component is redistributed without its licence text or notice in the package');
    if (c.ref.startsWith('native:') && c.resolution === 'derived') find('review', 'version-derived', where, `the version (${c.version}) is worked out from other facts, not stated by the component: ${c.notes.find((n) => n.startsWith('Version and licence text from')) ?? 'see the record'}`);
    if (c.ref.startsWith('native:') && c.resolution === 'unresolved' && c.licenseFiles.length > 0 && c.notes.some((n) => n.includes('Licence text identical across releases'))) find('review', 'version-unresolved-text-stable', where, 'the version is not known, but the licence text is identical in every release that could be it');
    else if (c.ref.startsWith('native:') && c.resolution === 'unresolved' && c.licenseFiles.length > 0) find('blocker', 'native-license-unmatched', where, 'the version is not known, so the licence text kept for it is the upstream project\'s current one and cannot be shown to match what is shipped');
    if (c.ref.startsWith('native:') && c.correspondingSource.length > 0 && c.license.applies.some((a) => a.startsWith('LGPL'))) find('review', 'lgpl-obligations', where, `LGPL: the licence text, a way to replace the library and the corresponding source (${c.correspondingSource.join(', ')}) have to accompany the package`);
  }
  // An LGPL library nobody reviewed, or one without its source, its licence text or its pinned version, stops the build.
  findings.push(...lgplFindings([...components.values()], options.lgplSources));
  if (unclaimed.length > 0) find('blocker', 'unclaimed-files', 'package', `${unclaimed.length} file(s) in the package belong to no component in the inventory`);

  return {
    arch: options.arch,
    components: [...components.values()].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0)),
    unclaimed,
    phantom,
    findings: findings.sort((a, b) => `${a.level}${a.code}${a.component}`.localeCompare(`${b.level}${b.code}${b.component}`)),
    fileCount: entries.length,
  };
}
