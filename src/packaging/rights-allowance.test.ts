import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { readIconState } from '../brand/icon-io';
import { ICON_PROVENANCE_PATH } from '../brand/icon';
import { ICON_RIGHTS_NOTICE_TEXT, NOTICE_FILE, rightsSection, type RightsNoticeRecord } from '../brand/rights-notice';
import { termMatcher } from './private-terms';
import { approvedLineNumber, approvedRightsLines, NOTICES_IN_APP, RIGHTS_MODULE_IN_APP, rightsModuleLine, type ApprovedTermLine } from './rights-allowance';
import { describeGate, scanPackage, type PackageFile } from './scan';

/*
 * The scoped rights-notice allowance of the package gate (DR-U2-Privacy). Synthetic terms only: the owner's own
 * terms never reach a test, CI or a log. The synthetic term below is a phrase of the approved wording, so it stands
 * where the owner's name stands in a real scan: on the rights notice's own lines.
 */

const ROOT = path.resolve(__dirname, '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'rights-allowance-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** A phrase of the approved wording, used as a private term. Not anyone's name. */
const TERM = 'original project artwork';
const OTHER_TERM = 'Zebrafinch Quillworth';
const matcher = () => termMatcher([TERM, OTHER_TERM]);

const rights = readIconState(ROOT).rights;
const allowed = approvedRightsLines(rights);
const file = (p: string, text: string): PackageFile => ({ path: p, data: Buffer.from(text, 'utf8') });

/** The compiled module as the build packs it: the approved line among the module's others. */
const moduleText = (line = rightsModuleLine()): string => ['"use strict";', 'Object.defineProperty(exports, "__esModule", { value: true });', line, 'exports.NOTICE_FILE = "third-party/licenses/app-icon-rights.txt";', ''].join('\n');
/** The packaged notices: other components' texts around the rights section. */
const noticesText = (section: string): string => ['THIRD-PARTY NOTICES', '', 'zod 3.25.76 (MIT)', 'Permission is hereby granted...', '', section, '', 'GNU LESSER GENERAL PUBLIC LICENSE', ''].join('\n');
const approvedApp = (): PackageFile[] => [
  file(RIGHTS_MODULE_IN_APP, moduleText()),
  file(NOTICES_IN_APP, noticesText(rightsSection(rights!))),
  file('Contents/Resources/app/dist/web/server.js', 'module.exports = 1;\n'),
];
const scan = (files: PackageFile[], allow: readonly ApprovedTermLine[] = allowed) => scanPackage(files, matcher(), [], 'synthetic', [], allow);

test('rights allowance: the checkout\'s rights notice verifies, and its approved lines are the module line and the notice line only', () => {
  assert.ok(rights, readIconState(ROOT).rightsProblems.join('; '));
  assert.deepEqual(allowed.map((a) => a.path), [RIGHTS_MODULE_IN_APP, NOTICES_IN_APP]);
  assert.equal(allowed[0]!.line, `exports.ICON_RIGHTS_NOTICE_TEXT = ${JSON.stringify(ICON_RIGHTS_NOTICE_TEXT)};`);
  assert.equal(allowed[1]!.line, ICON_RIGHTS_NOTICE_TEXT);
  // The synthetic term is on the approved lines, as the owner's name is in a real scan.
  assert.equal(matcher().linesWithTerms(allowed[0]!.line).length, 1);
  assert.equal(matcher().linesWithTerms(ICON_RIGHTS_NOTICE_TEXT).length, 1);
});

test('rights allowance: the exact approved material at its exact places is classified APPROVED_RIGHTS_NOTICE, and the gate is clean', () => {
  for (const prefix of ['', 'Renaski.app/']) {
    const r = scan(approvedApp().map((f) => ({ ...f, path: `${prefix}${f.path}` })));
    assert.equal(r.status, 'clean', describeGate(r));
    assert.deepEqual(r.findings, []);
    assert.deepEqual(
      r.approved.map((f) => `${f.path}:${f.line} ${f.classification}`),
      [`${prefix}${RIGHTS_MODULE_IN_APP}:3 APPROVED_RIGHTS_NOTICE`, `${prefix}${NOTICES_IN_APP}:8 APPROVED_RIGHTS_NOTICE`],
    );
  }
});

test('rights allowance: the DR-U1 shape (the term on the compiled module and in the notices) no longer blocks, and blocked with no allowance', () => {
  // DR-U1 (2026-12-13): the owner's term on line 17 of dist/brand/rights-notice.js blocked privacy-local.
  const r = scan(approvedApp(), []);
  assert.equal(r.status, 'blocked');
  assert.deepEqual(r.findings.map((f) => `${f.path}:${f.line} ${f.rule}`), [`${RIGHTS_MODULE_IN_APP}:3 private term`, `${NOTICES_IN_APP}:8 private term`]);
  assert.deepEqual(r.approved, []);
  assert.equal(scan(approvedApp()).status, 'clean');
});

test('rights allowance: the term in ordinary application content, or in any JS, JSON or data file, blocks', () => {
  for (const [p, text] of [
    ['Contents/Resources/app/dist/web/page.js', `const credit = "${TERM}";\n`],
    ['Contents/Resources/app/dist/data/people.json', JSON.stringify({ name: TERM })],
    ['Contents/Resources/app/package.json', `{"author": "${TERM}"}\n`],
    ['Contents/Resources/app/dist/seed.csv', `id,name\n1,${TERM}\n`],
  ] as const) {
    const r = scan([...approvedApp(), file(p, text)]);
    assert.equal(r.status, 'blocked', p);
    assert.ok(r.findings.length > 0 && r.findings.every((f) => f.path === p), r.findings.map((f) => `${f.path}:${f.line} ${f.rule}`).join('|'));
    assert.equal(r.approved.length, 2, 'the approved lines stay classified, and do not hide the other');
  }
});

test('rights allowance: at the approved path, a line other than the approved one blocks; so does the approved text with anything added', () => {
  const extra = `${moduleText()}exports.CREDIT = "${TERM}";\n`;
  assert.deepEqual(scan([file(RIGHTS_MODULE_IN_APP, extra)]).findings.map((f) => `${f.path}:${f.line}`), [`${RIGHTS_MODULE_IN_APP}:5`]);
  // The approved wording with a word appended, or a comment after it on the same line.
  const appended = moduleText(`exports.ICON_RIGHTS_NOTICE_TEXT = ${JSON.stringify(`${ICON_RIGHTS_NOTICE_TEXT} ${OTHER_TERM}`)};`);
  assert.equal(scan([file(RIGHTS_MODULE_IN_APP, appended)]).status, 'blocked');
  assert.equal(scan([file(RIGHTS_MODULE_IN_APP, moduleText(`${rightsModuleLine()} // ${TERM}`))]).status, 'blocked');
  // In the notices, the notice line outside its section.
  assert.equal(scan([file(NOTICES_IN_APP, noticesText(ICON_RIGHTS_NOTICE_TEXT))]).status, 'blocked');
});

test('rights allowance: tampered rights content at the approved path blocks', () => {
  const tampered = ICON_RIGHTS_NOTICE_TEXT.replace('All rights reserved.', 'Some rights reserved.');
  assert.notEqual(tampered, ICON_RIGHTS_NOTICE_TEXT);
  assert.equal(scan([file(RIGHTS_MODULE_IN_APP, moduleText(`exports.ICON_RIGHTS_NOTICE_TEXT = ${JSON.stringify(tampered)};`))]).status, 'blocked');
  assert.equal(scan([file(NOTICES_IN_APP, noticesText(rightsSection(rights!).replace(ICON_RIGHTS_NOTICE_TEXT, tampered)))]).status, 'blocked');
  // A section for another record (another digest or icon) is not the approved section.
  const other: RightsNoticeRecord = { ...rights!, sha256: '0'.repeat(64) };
  assert.equal(scan([file(NOTICES_IN_APP, noticesText(rightsSection(other)))]).status, 'blocked');
});

test('rights allowance: the approved material at a wrong path, under a suffix, or inside an archive blocks', () => {
  for (const p of [
    'Contents/Resources/app/dist/brand/rights-notice-copy.js',
    'Contents/Resources/app/dist/web/rights-notice.js',
    `node_modules/x/${RIGHTS_MODULE_IN_APP}`,
    `Other.app/${RIGHTS_MODULE_IN_APP}`,
    `Renaski.app/Renaski.app/${RIGHTS_MODULE_IN_APP}`,
    RIGHTS_MODULE_IN_APP.toLowerCase(),
  ]) {
    assert.equal(scan([file(p, moduleText())]).status, 'blocked', p);
  }
  assert.equal(scan([file('Contents/Resources/licenses/OTHER_NOTICES.txt', noticesText(rightsSection(rights!)))]).status, 'blocked');
  // Swapped: each approved text at the other's place.
  assert.equal(scan([file(NOTICES_IN_APP, moduleText())]).status, 'blocked');
  assert.equal(scan([file(RIGHTS_MODULE_IN_APP, noticesText(rightsSection(rights!)))]).status, 'blocked');
  // Never inside an archive, whatever the member's name.
  const nested = approvedLineNumber(`x.zip!/${RIGHTS_MODULE_IN_APP}`, moduleText(), allowed[0]!);
  assert.equal(nested, null);
});

test('rights allowance: an approved block twice in its file blocks, and so does the approved line repeated outside its block', () => {
  const twice = `${moduleText()}${rightsModuleLine()}\n`;
  const r = scan([file(RIGHTS_MODULE_IN_APP, twice)]);
  assert.equal(r.status, 'blocked');
  assert.deepEqual(r.findings.map((f) => f.line), [3, 5]);
  assert.deepEqual(r.approved, []);
  const section = rightsSection(rights!);
  assert.equal(scan([file(NOTICES_IN_APP, noticesText(`${section}\n\n${section}`))]).status, 'blocked');
  // The section once, and its notice line once more elsewhere: the section's line is approved, the other blocks.
  const plus = scan([file(NOTICES_IN_APP, `${noticesText(section)}${ICON_RIGHTS_NOTICE_TEXT}\n`)]);
  assert.deepEqual(plus.approved.map((f) => f.line), [8]);
  assert.deepEqual(plus.findings.map((f) => f.line), [16]);
});

test('rights allowance: the approved occurrence and one more anywhere else: the other still blocks', () => {
  const r = scan([...approvedApp(), file('Contents/Resources/app/dist/web/about.html', `<p>${TERM}</p>\n`)]);
  assert.equal(r.status, 'blocked');
  assert.deepEqual(r.findings.map((f) => f.path), ['Contents/Resources/app/dist/web/about.html']);
  assert.equal(r.approved.length, 2);
});

test('rights allowance: with no verified rights notice, nothing is approved and every line with a term blocks', () => {
  assert.deepEqual(approvedRightsLines(undefined), []);
  assert.equal(scan(approvedApp(), approvedRightsLines(undefined)).status, 'blocked');
  // A checkout whose notice file was changed by one character: the record no longer verifies, so no allowance.
  const root = path.join(tmp, 'checkout');
  const record = JSON.parse(readFileSync(path.join(ROOT, 'desktop', 'icon', 'icon.json'), 'utf8')) as { source: string; icns: string; preview: string };
  for (const rel of ['desktop/icon/icon.json', record.source, record.icns, record.preview, ICON_PROVENANCE_PATH, NOTICE_FILE]) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    copyFileSync(path.join(ROOT, rel), path.join(root, rel));
  }
  assert.ok(readIconState(root).rights, 'the copy verifies before it is changed');
  writeFileSync(path.join(root, NOTICE_FILE), readFileSync(path.join(root, NOTICE_FILE), 'utf8').replace('reserved', 'reserved!'));
  const changed = readIconState(root);
  assert.equal(changed.rights, undefined);
  assert.ok(changed.rightsProblems.length > 0);
  assert.equal(scan(approvedApp(), approvedRightsLines(changed.rights)).status, 'blocked');
  // The notice file missing.
  rmSync(path.join(root, NOTICE_FILE));
  assert.equal(readIconState(root).rights, undefined);
});

test('rights allowance: several unrelated findings all stay visible and blocking beside the approved lines', () => {
  const r = scan([
    ...approvedApp(),
    file('Contents/Resources/app/dist/a.js', `x("${OTHER_TERM}")\n`),
    file('Contents/Resources/app/dist/b.txt', `${TERM}\n`),
    file('Contents/Resources/app/dist/c.json', `{"k": "${OTHER_TERM}"}\n`),
  ]);
  assert.equal(r.status, 'blocked');
  assert.deepEqual(r.findings.map((f) => f.path).sort(), ['Contents/Resources/app/dist/a.js', 'Contents/Resources/app/dist/b.txt', 'Contents/Resources/app/dist/c.json']);
  assert.equal(r.approved.length, 2);
});

test('rights allowance: the gate\'s report names paths, lines and classifications, never a term', () => {
  const clean = describeGate(scan(approvedApp()));
  assert.match(clean, /Package gate: clean against SYNTHETIC terms only/);
  assert.match(clean, /2 line\(s\) with a private term approved as the owner's rights notice at its exact place/);
  assert.ok(clean.includes(`${RIGHTS_MODULE_IN_APP}:3  APPROVED_RIGHTS_NOTICE`));
  const blocked = describeGate(scan([...approvedApp(), file('Contents/Resources/app/dist/b.txt', `${OTHER_TERM}\n`)]));
  for (const text of [clean, blocked]) {
    assert.ok(!text.toLowerCase().includes(TERM) && !text.includes(OTHER_TERM), 'no term in the report');
    assert.ok(!text.includes(ICON_RIGHTS_NOTICE_TEXT), 'no approved wording in the report');
  }
  // With nothing approved, the report is the one it always was.
  assert.doesNotMatch(describeGate(scan([file('a.txt', 'nothing\n')])), /approved/);
});

test('rights allowance: the TypeScript compiler writes the approved line, once, into the module the app carries', () => {
  // The project's own compiler and tsconfig, as `npm run build` runs them, for the one source file.
  const out = path.join(tmp, 'tsc');
  mkdirSync(out);
  const config = path.join(out, 'tsconfig.json');
  writeFileSync(config, JSON.stringify({ extends: path.join(ROOT, 'tsconfig.json'), compilerOptions: { outDir: path.join(out, 'dist'), rootDir: path.join(ROOT, 'src'), noEmit: false, incremental: false, typeRoots: [path.join(ROOT, 'node_modules', '@types')], types: ['node'] }, files: [path.join(ROOT, 'src', 'brand', 'rights-notice.ts')], include: [] }));
  const run = spawnSync(path.join(ROOT, 'node_modules', '.bin', 'tsc'), ['-p', config], { encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  const emitted = readFileSync(path.join(out, 'dist', 'brand', 'rights-notice.js'), 'utf8');
  assert.equal(emitted.split('\n').filter((l) => l === rightsModuleLine()).length, 1);
  assert.notEqual(approvedLineNumber(RIGHTS_MODULE_IN_APP, emitted, allowed[0]!), null);
  assert.equal(RIGHTS_MODULE_IN_APP, `Contents/Resources/app/dist/${path.relative(path.join(ROOT, 'src'), path.join(ROOT, 'src', 'brand', 'rights-notice.ts')).replace(/\.ts$/, '.js')}`);
});
