// `npm run desktop:icon` checks, and `npm run desktop:icon -- --write` makes,
// the application icon in `desktop/icon/` (ADR 1064, icon addendum).
//
// The icon is drawn from the Quantum Sphinx symbol (QS-SYM-01, framed; see ICON_PROVENANCE_PATH) by `src/brand/icon-render.ts`: the
// mark as it is, on the approved light tile of `ICON_SPEC`. It refuses until the
// owner has confirmed, in the mark's provenance file, that the mark may be used
// as the application icon. No tool outside this repository draws or assembles
// anything, nothing is fetched and nothing is uploaded.
//
// `--check` (the default) draws the icon again in memory and compares it with the
// files and the record: the same pixels in every entry, and the digests the record
// names. Bytes may differ only if this machine's zlib compresses differently; the
// pixels may not.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ICON_MARK_PATH, ICON_PROVENANCE_PATH, ICON_RECORD_FORMAT, iconRecordProblems, iconRights, sourceProblem, type IconRecord } from '../brand/icon';
import { decodePng, encodePng, readIcns, renderIcns, renderIconTile } from '../brand/icon-render';

const ROOT = path.resolve(__dirname, '..', '..');
const MARK = ICON_MARK_PATH;
const PROVENANCE = ICON_PROVENANCE_PATH;
const ICNS = 'desktop/icon/Renaski.icns';
const PREVIEW = 'desktop/icon/Renaski-1024.png';
const RECORD = 'desktop/icon/icon.json';

const abs = (rel: string): string => path.join(ROOT, rel);
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const shaOf = (rel: string): string | null => (fs.existsSync(abs(rel)) ? sha(fs.readFileSync(abs(rel))) : null);

function samePixels(a: Uint8Array, b: Uint8Array): boolean {
  const x = decodePng(a);
  const y = decodePng(b);
  return x.width === y.width && x.height === y.height && Buffer.from(x.data).equals(Buffer.from(y.data));
}

function main(): number {
  const rights = iconRights(fs.readFileSync(abs(PROVENANCE), 'utf8'));
  if (!rights.established) {
    process.stderr.write(`No icon: ${rights.why}.\nTo allow it, the owner adds to ${PROVENANCE} the line\n  - Rights confirmed by the owner: YYYY-MM-DD — <what is confirmed>\n`);
    return 1;
  }
  const markBytes = fs.readFileSync(abs(MARK));
  const mark = decodePng(markBytes);
  const problem = sourceProblem(mark.width, mark.height);
  if (problem) throw new Error(problem);
  const icns = renderIcns(mark);
  const preview = encodePng(renderIconTile(mark, 1024));

  if (process.argv.includes('--write')) {
    fs.mkdirSync(path.dirname(abs(ICNS)), { recursive: true });
    fs.writeFileSync(abs(ICNS), icns);
    fs.writeFileSync(abs(PREVIEW), preview);
    const record: IconRecord = { format: ICON_RECORD_FORMAT, source: MARK, sourceSha256: sha(markBytes), icns: ICNS, icnsSha256: sha(icns), preview: PREVIEW, previewSha256: sha(preview) };
    fs.writeFileSync(abs(RECORD), `${JSON.stringify(record, null, 2)}\n`);
    process.stdout.write(`${ICNS} ${record.icnsSha256}\n${PREVIEW} ${record.previewSha256}\n${RECORD} written\n`);
    return 0;
  }

  const record = JSON.parse(fs.readFileSync(abs(RECORD), 'utf8')) as IconRecord;
  const problems = iconRecordProblems(record, { sourceSha256: shaOf(MARK), icnsSha256: shaOf(ICNS), previewSha256: shaOf(PREVIEW), rightsEstablished: rights.established });
  const kept = readIcns(fs.readFileSync(abs(ICNS)));
  const drawn = readIcns(icns);
  if (kept.length !== drawn.length || kept.some((e, i) => e.type !== drawn[i]!.type)) problems.push('the .icns entries are not the ones the renderer writes');
  else for (let i = 0; i < kept.length; i += 1) if (!samePixels(kept[i]!.data, drawn[i]!.data)) problems.push(`the ${kept[i]!.type} entry is not what the mark draws`);
  if (!samePixels(fs.readFileSync(abs(PREVIEW)), preview)) problems.push('the preview is not what the mark draws');
  if (problems.length > 0) {
    process.stderr.write(`The icon does not hold:\n${problems.map((p) => `  - ${p}`).join('\n')}\n`);
    return 1;
  }
  const bytes = sha(icns) === record.icnsSha256 ? 'byte for byte' : 'pixel for pixel (this zlib compresses differently)';
  process.stdout.write(`The icon holds: ${ICNS} ${record.icnsSha256} is the mark ${record.sourceSha256.slice(0, 12)}… on the approved tile, ${bytes}.\n`);
  return 0;
}

try {
  process.exit(main());
} catch (err) {
  process.stderr.write(`No icon: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}
