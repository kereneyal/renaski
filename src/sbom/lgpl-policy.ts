import type { LgplSources } from './lgpl-sources';
import type { Component, Finding } from './model';

/*
 * The LGPL libraries the package may carry, and what each must have with it (ADR 1064, P3-0b remediation §4). Pure.
 * Only the libraries reviewed in docs/desktop-release/p3-0b-remediation.md §4 are listed; any other LGPL component is
 * a blocker until it is reviewed and added here. The table is also where the notices take the replacement steps
 * from, so a library that is listed always has them.
 */

export interface ReviewedLgpl {
  /** The component id, as `native:<id>@<version>` in the inventory. */
  id: string;
  /** The file a person replaces, and the folder it sits in inside the installed application. */
  file: string;
  folder: string;
}

export const REVIEWED_LGPL: readonly ReviewedLgpl[] = [
  { id: 'ffmpeg', file: 'libffmpeg.dylib', folder: 'Renaski.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/' },
  { id: 'libiconv', file: 'libiconv.2.dylib', folder: 'Renaski.app/Contents/Resources/app/node_modules/@embedded-postgres/darwin-<arch>/native/lib/' },
];

/** The command the replacement steps give, and the words that say what it costs: both must be in the notices. */
/** The framework that seals libffmpeg.dylib, inside a working copy named Renaski-local.app. */
const LOCAL_FRAMEWORK = 'Renaski-local.app/Contents/Frameworks/Electron Framework.framework/Versions/A';
const LOCAL_FFMPEG = `${LOCAL_FRAMEWORK}/Libraries/libffmpeg.dylib`;
const KEEP = '--preserve-metadata=identifier,entitlements,flags';
/** The PostgreSQL program that loads libiconv (through libxml2), inside the working copy. */
const LOCAL_POSTGRES = 'Renaski-local.app/Contents/Resources/app/node_modules/@embedded-postgres/darwin-<arch>/native/bin/postgres';
/** The one entitlement a program re-signed ad hoc needs to load a library signed ad hoc (an ad hoc signature has no Team ID). */
const LIBRARY_VALIDATION_ENTITLEMENT = 'com.apple.security.cs.disable-library-validation';

/** The line that makes the working copy; the steps work on it, never on the app the person runs. */
export const WORKING_COPY_STEP = 'ditto Renaski.app Renaski-local.app';
/**
 * The re-signing from the inside out, ad hoc. The library and the framework keep their flags (the hardened runtime among
 * them). Each program that loads the library, then the application, keeps the hardened runtime and its entitlements and
 * gains only disable-library-validation: with the hardened runtime, a program signed ad hoc (no Team ID) is refused any
 * library that is not Apple's or its own team's, so the copy stops at launch ("different Team IDs"). Measured 2026-12-14
 * on the codec-free arm64 build (DR-LGPL P1-2): keeping the flags alone does not start; these steps start. Never `--deep`.
 */
export const RESIGN_STEPS: readonly string[] = [
  `codesign --force --sign - --options runtime "${LOCAL_FFMPEG}"`,
  `codesign --force --sign - ${KEEP} "${LOCAL_FRAMEWORK}"`,
  'rm -f entitlements.plist; codesign -d --entitlements :- "<program>" > entitlements.plist; [ -s entitlements.plist ] || rm entitlements.plist',
  `/usr/libexec/PlistBuddy -c "Add :${LIBRARY_VALIDATION_ENTITLEMENT} bool true" entitlements.plist`,
  'codesign --force --sign - --options runtime --entitlements entitlements.plist --preserve-metadata=identifier "<program>"',
];
/** The re-signing that keeps only the flags on a program: it does not start (measured). Notices must not give it. */
const NOT_STARTING: readonly string[] = [
  `codesign --force --sign - ${KEEP} "Renaski-local.app/Contents/Frameworks/<each Renaski Helper*.app>"`,
  `codesign --force --sign - ${KEEP} Renaski-local.app`,
];
export const VERIFY_STEP = 'codesign --verify --deep --strict --verbose=2 Renaski-local.app';
export const RESIGN_CONSEQUENCE = "no longer carries the publisher's Developer ID signature or notarization, and no step can give them back";

/**
 * What the notices say about the FFmpeg library the package carries (the owner's codec decision, 2026-12-14): Electron's
 * codec-free build, built with build/args/ffmpeg.gn (proprietary_codecs = false). The build holds the library to it.
 */
export function codecFreeStatement(electronVersion: string): string {
  return `The FFmpeg library in this package is Electron ${electronVersion}'s codec-free build of FFmpeg (built with proprietary_codecs = false, from the arguments in its source archive): it has no H.264, HEVC or AAC decoder, encoder or parser, and no external codec library.`;
}

/** The replacement steps the notices give, for the libraries the package carries. */
export function replacementSteps(replaceable: readonly ReviewedLgpl[]): string[] {
  return [
    'You may replace these libraries with a modified version of your own, under the LGPL. Do it on a copy of the application, never on the one you use every day. The libraries are: ' +
      `${replaceable.map((r) => `${r.file} in ${r.folder}`).join(', and ')}.`,
    'For FFmpeg (libffmpeg.dylib), on macOS:',
    `1. Quit Renaski Desktop and make a working copy: ${WORKING_COPY_STEP}`,
    '2. Note what the copy is: codesign -dv --entitlements - Renaski-local.app (the identifier io.github.kereneyal.renaski, the flags, among them the hardened runtime, and the entitlements), and lipo -archs Renaski-local.app/Contents/MacOS/Renaski.',
    '3. Check the replacement against the library it replaces: lipo -archs (the same architecture), otool -D (the same install name, @loader_path/libffmpeg.dylib in this build) and otool -L (no library the original does not use, other than those in /usr/lib and /System/Library). It must be a regular file, not a link.',
    `4. Replace only that library: cp libffmpeg.dylib "${LOCAL_FFMPEG}"`,
    `5. Sign the library ad hoc, keeping the hardened runtime: ${RESIGN_STEPS[0]}`,
    `6. Sign the framework again, ad hoc, keeping its identifier, entitlements and flags: ${RESIGN_STEPS[1]}`,
    `7. Sign each program that loads it again, ad hoc: each helper application (Renaski-local.app/Contents/Frameworks/<each Renaski Helper*.app>), then the application (Renaski-local.app). Each keeps its identifier, the hardened runtime and its entitlements, and gains one: ${LIBRARY_VALIDATION_ENTITLEMENT}. An ad hoc signature has no Team ID, and with the hardened runtime macOS gives a program only libraries of its own team unless that entitlement is present: without it the copy stops at launch ("different Team IDs"). For each, with <program> standing for it:`,
    ...RESIGN_STEPS.slice(2).map((c) => `   ${c}`),
    `8. Check it: ${VERIFY_STEP}; codesign -dv --entitlements - Renaski-local.app must show the hardened runtime and the entitlements step 2 showed, with ${LIBRARY_VALIDATION_ENTITLEMENT} added; then start the copy.`,
    `The working copy is then signed ad hoc, for this computer only: it ${RESIGN_CONSEQUENCE}. Library validation is off for the programs you re-signed in that copy, which is what lets them load a library you signed; the application you installed keeps its own signatures. Keeping the publisher's Developer ID after a replacement is not possible. macOS may ask before opening the copy, and what the application kept in your Keychain may ask for access again or have to be entered again.`,
    `GNU libiconv (libiconv.2.dylib) is replaced the same way, on the working copy: copy it over the one in Renaski-local.app/Contents/Resources/app/node_modules/@embedded-postgres/darwin-<arch>/native/lib/, sign it as in step 5, sign the PostgreSQL program that loads it (${LOCAL_POSTGRES}) as in step 7, then the application as in step 7, and check it as in step 8.`,
    'These steps replace a library in that copy of the application only. The licence of the library still applies to the replacement.',
  ];
}

/**
 * `native:libiconv@1.19` and `native:ffmpeg` are `libiconv` and `ffmpeg`: the parts of the Electron framework carry no
 * version in their ref (inventory.ts). Anything that is not a native part keeps its kind, so it never matches a reviewed id.
 */
export function componentId(ref: string): string {
  const m = /^native:([^@]+)(?:@|$)/.exec(ref);
  return m ? m[1]! : ref.replace(/@[^@]*$/, '');
}

const isLgpl = (c: Pick<Component, 'license'>): boolean => c.license.applies.some((a) => a.startsWith('LGPL'));

/**
 * What stops a build about its LGPL components: one nobody reviewed, a reviewed one without its corresponding source
 * or its licence text, and one whose version is not the one the source on offer is for.
 */
export function lgplFindings(components: readonly Component[], pins?: LgplSources): Finding[] {
  const out: Finding[] = [];
  const pinned: Record<string, string | undefined> = { ffmpeg: pins?.ffmpeg.version, libiconv: pins?.libiconv.version };
  for (const c of components.filter(isLgpl)) {
    const id = componentId(c.ref);
    if (!REVIEWED_LGPL.some((r) => r.id === id)) {
      out.push({ level: 'blocker', code: 'lgpl-unreviewed', component: c.ref, message: `${c.name} is ${c.license.expression} and has not been reviewed: its source, its replacement and its notice are not settled (src/sbom/lgpl-policy.ts)` });
      continue;
    }
    if (c.correspondingSource.length === 0) out.push({ level: 'blocker', code: 'lgpl-source-missing', component: c.ref, message: `${c.name} is LGPL and the record offers no corresponding source for it` });
    if (c.licenseFiles.length === 0) out.push({ level: 'blocker', code: 'lgpl-licence-missing', component: c.ref, message: `${c.name} is LGPL and ships without its licence text` });
    const want = pinned[id];
    if (pins && want !== c.version) out.push({ level: 'blocker', code: 'lgpl-version-unpinned', component: c.ref, message: `${c.name} ${c.version} ships, and the corresponding source pinned in third-party/lgpl-sources.json is for ${want ?? 'nothing'}` });
  }
  return out;
}

/**
 * What the notices must say for the LGPL components they cover: the section, each library's corresponding source,
 * the replacement steps naming its file, the ad hoc re-signing and what it costs, and the Electron the FFmpeg library
 * comes from, and no other.
 */
export function lgplNoticeProblems(text: string, components: readonly Component[], electronVersion: string | undefined, sources?: SourceArchives): string[] {
  const lgpl = components.filter(isLgpl);
  if (lgpl.length === 0) return [];
  const out: string[] = [];
  if (!text.includes('LGPL LIBRARIES AND THEIR SOURCE')) out.push('the notices have no section on the LGPL libraries and their source');
  if (!text.includes('REPLACING AN LGPL LIBRARY')) out.push('the notices do not say how to replace an LGPL library');
  if (!text.includes(WORKING_COPY_STEP)) out.push('the replacement steps do not work on a copy of the application');
  for (const step of RESIGN_STEPS) if (!text.includes(step)) out.push(`the replacement steps do not give the inside-out ad hoc re-signing (${step})`);
  for (const step of NOT_STARTING) if (text.includes(step)) out.push(`the replacement steps re-sign a program keeping only its flags, and such a copy does not start (${step})`);
  if (!text.includes(LOCAL_POSTGRES)) out.push('the replacement steps do not re-sign the PostgreSQL program that loads libiconv');
  if (!text.includes(VERIFY_STEP)) out.push('the replacement steps do not end with a strict verification');
  if (!text.includes(RESIGN_CONSEQUENCE)) out.push('the replacement steps do not say that the Developer ID signature and the notarization are lost for good');
  // Signing with --deep re-signs whatever is inside, in no stated order and without keeping entitlements: never an instruction.
  for (const line of text.split('\n')) if (/codesign\b/.test(line) && /--deep\b/.test(line) && /--sign\b|\s-s\s/.test(line)) out.push(`the notices sign with --deep: ${line.trim().slice(0, 80)}`);
  for (const c of lgpl) {
    for (const s of c.correspondingSource) if (!text.includes(s)) out.push(`the notices do not offer ${s} as the source of ${c.name}`);
    const r = REVIEWED_LGPL.find((x) => x.id === componentId(c.ref));
    if (r && !(text.includes(r.file) && text.includes(r.folder))) out.push(`the replacement steps do not name ${r.folder}${r.file}`);
  }
  // The archives a release attaches, by their exact names, and where releases are published; never a claim that one was.
  if (sources) {
    if (!text.includes('SOURCE ARCHIVES')) out.push('the notices do not name the source archives a release attaches');
    if (!text.includes(sources.releasesUrl)) out.push(`the notices do not say where releases are published (${sources.releasesUrl})`);
    for (const a of sources.archives) if (!text.includes(`- ${a.file}: ${a.library} ${a.version}`)) out.push(`the notices do not name ${a.file}`);
  }
  // The package carries no proprietary-codec FFmpeg (the owner's codec decision): a notice that says otherwise describes another build.
  if (/proprietary codecs|among them H\.264/i.test(text)) out.push('the notices describe an FFmpeg with the proprietary codecs, and the package carries the codec-free build');
  if (/published with this release/i.test(text)) out.push('the notices say the sources were published with this release, which a build cannot know');
  if (lgpl.some((c) => componentId(c.ref) === 'ffmpeg')) {
    const named = [...text.matchAll(/\bElectron (\d+\.\d+\.\d+)\b/g)].map((m) => m[1]!);
    if (!electronVersion) out.push('the Electron in the package is not known, so the FFmpeg notice cannot be checked');
    else {
      if (!named.includes(electronVersion)) out.push(`the notices do not name Electron ${electronVersion}, the one the FFmpeg library comes from`);
      if (!text.includes(codecFreeStatement(electronVersion))) out.push(`the notices do not say the FFmpeg library is Electron ${electronVersion}'s codec-free build`);
      for (const v of new Set(named)) if (v !== electronVersion) out.push(`the notices name Electron ${v}, and the package carries ${electronVersion}`);
    }
  }
  return out;
}

/** One corresponding-source file a release attaches, as the notices name it. */
export interface SourceArchive {
  file: string;
  library: string;
  version: string;
  upstream: string;
}

/** The source archives a release attaches beside its disk images, and where its releases are published. */
export interface SourceArchives {
  releasesUrl: string;
  archives: SourceArchive[];
}

/** The archives the pins call for, by the exact names `lgpl:sources` writes and a release publishes. */
export function sourceArchivesFor(pins: LgplSources, releasesUrl: string): SourceArchives {
  const base = (url: string): string => new URL(url).pathname.split('/').pop()!;
  return {
    releasesUrl,
    archives: [
      { file: pins.ffmpeg.sourceArchive.file, library: 'FFmpeg', version: pins.ffmpeg.version, upstream: `${pins.ffmpeg.repository}/+/${pins.ffmpeg.commit}, with the patches and build files of Electron ${pins.ffmpeg.electron.version}` },
      { file: base(pins.libiconv.url), library: 'GNU libiconv', version: pins.libiconv.version, upstream: pins.libiconv.url },
      { file: base(pins.libiconv.signatureUrl), library: 'GNU libiconv (upstream signature of the archive above)', version: pins.libiconv.version, upstream: pins.libiconv.signatureUrl },
    ],
  };
}
