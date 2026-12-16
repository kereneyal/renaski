/*
 * The application icon (ADR 1064, P3-0b; the icon addendum). Pure. An icon is
 * made only from the brand mark whose usage rights the owner has confirmed in its
 * provenance file (`ICON_PROVENANCE_PATH`: the Quantum Sphinx symbol QS-SYM-01,
 * confirmed 2026-12-15; until then the legacy `renaski-mark.png`). The derived icon is drawn by `icon-render.ts`, kept in
 * `desktop/icon/` and bound by digest in `desktop/icon/icon.json`; a build, the
 * SBOM and the release gates accept that file and nothing else, and never
 * electron-builder's stock icon.
 */

/** electron-builder 26.18.1's stock `icon.icns`, the one a build given no icon of its own carries. Never Renaski's icon. */
export const STOCK_ICON_SHA256 = '7b48fad054d8e926725a23b6de421dc3d29f918455d452e3bb1a26bead8f29b9';

export const ICON_RECORD_FORMAT = 'renaski-app-icon/1';
/** The icon's source mark and the provenance file recording the owner's confirmation that it may be the application icon. */
export const ICON_MARK_PATH = 'desktop/icon/quantum-sphinx-mark.png';
export const ICON_PROVENANCE_PATH = 'desktop/icon/quantum-sphinx-mark.source.md';

/** `desktop/icon/icon.json`: which mark the icon was drawn from, the files drawn, and their digests. */
export interface IconRecord {
  format: string;
  source: string;
  sourceSha256: string;
  icns: string;
  icnsSha256: string;
  preview: string;
  previewSha256: string;
}

/** The digests of the files as they are on disk, and whether the owner has confirmed the mark's use as the icon. */
export interface IconFacts {
  sourceSha256: string | null;
  icnsSha256: string | null;
  previewSha256: string | null;
  rightsEstablished: boolean;
}

const SHA256 = /^[0-9a-f]{64}$/;

/** Everything that keeps the recorded icon from being the application's icon. Empty only when the record, the files and the rights agree. */
export function iconRecordProblems(record: IconRecord, facts: IconFacts): string[] {
  const out: string[] = [];
  if (record.format !== ICON_RECORD_FORMAT) out.push(`the icon record is not ${ICON_RECORD_FORMAT}`);
  for (const k of ['sourceSha256', 'icnsSha256', 'previewSha256'] as const) if (!SHA256.test(record[k])) out.push(`${k} is not a SHA-256`);
  if (record.icnsSha256 === STOCK_ICON_SHA256 || facts.icnsSha256 === STOCK_ICON_SHA256) out.push("the icon is electron-builder's stock icon");
  if (facts.sourceSha256 !== record.sourceSha256) out.push('the mark on disk is not the one the icon was drawn from');
  if (facts.icnsSha256 !== record.icnsSha256) out.push('the .icns on disk is not the recorded one');
  if (facts.previewSha256 !== record.previewSha256) out.push('the preview on disk is not the recorded one');
  if (!facts.rightsEstablished) out.push('the owner has not confirmed that the mark may be used as the application icon');
  return out;
}

/** The icon's digest a release binds `icon-rights` to: the recorded `.icns`, only when nothing is wrong with it. */
export function approvedIconSha256(record: IconRecord, facts: IconFacts): string | undefined {
  return iconRecordProblems(record, facts).length === 0 ? record.icnsSha256 : undefined;
}

/** The files of a macOS `.iconset`, and the pixel size of each. */
export const ICONSET: readonly { name: string; px: number }[] = [
  { name: 'icon_16x16.png', px: 16 },
  { name: 'icon_16x16@2x.png', px: 32 },
  { name: 'icon_32x32.png', px: 32 },
  { name: 'icon_32x32@2x.png', px: 64 },
  { name: 'icon_128x128.png', px: 128 },
  { name: 'icon_128x128@2x.png', px: 256 },
  { name: 'icon_256x256.png', px: 256 },
  { name: 'icon_256x256@2x.png', px: 512 },
  { name: 'icon_512x512.png', px: 512 },
  { name: 'icon_512x512@2x.png', px: 1024 },
];

export interface RightsStatus {
  established: boolean;
  why: string;
}

/**
 * The owner's confirmation is one line in the provenance file:
 * `- Rights confirmed by the owner: YYYY-MM-DD — <what is confirmed>`.
 * Anything else, including a note that records provenance only, establishes nothing.
 */
export function iconRights(provenance: string): RightsStatus {
  const m = /^- Rights confirmed by the owner: (\d{4}-\d{2}-\d{2}) — (.{12,})$/m.exec(provenance);
  if (m) return { established: true, why: `confirmed on ${m[1]}` };
  if (/provenance only/i.test(provenance)) return { established: false, why: 'the provenance file records where the mark came from and says it makes no claim about rights; the owner has not confirmed that it may be used as the application icon' };
  return { established: false, why: 'no confirmation of usage rights is recorded' };
}

/** What a source image must be to make an icon: a square PNG at least as large as the largest size. */
export function sourceProblem(width: number, height: number): string | null {
  if (width !== height) return `the mark is ${width}x${height}: an icon needs a square source`;
  if (width < 1024) return `the mark is ${width}px: the largest icon size is 1024px`;
  return null;
}

/*
 * The approved DIRECTION for the icon's layout (P3-M1a): the existing mark on a
 * light tile. This is a specification and its checks only. It does not draw
 * anything, does not say the rights are established (`iconRights` does) and does
 * not mark the icon approved for distribution; the shipping icon is unchanged.
 */
export const ICON_SPEC = {
  /** The tile's fill: the dashboard's warm paper surface (src/web/tokens.ts). */
  background: '#F8F5F1',
  /** The mark's share of the tile's side, as a range the owner approved. */
  markShare: { min: 0.62, max: 0.66, target: 0.64 },
  /** macOS's icon grid: the artwork is 824 px of a 1024 px canvas, corner radius about 185 px; the rest is margin. */
  canvas: 1024,
  artwork: 824,
  /** Under this many pixels a side the mark is not drawn smaller than `MIN_LEGIBLE_MARK_PX` across. */
  minLegibleMarkPx: 8,
  /** A pixel whose alpha is between these is a semi-transparent edge pixel. */
  edge: { low: 8, high: 247 },
  /** At most this share of the mark's pixels may be semi-transparent (anti-aliasing of the outline only). */
  maxEdgeShare: 0.04,
} as const;

/** Where the mark sits in a tile of `tilePx`: a centred square whose side is the target share of the artwork. */
export function markBox(tilePx: number, share: number = ICON_SPEC.markShare.target): { side: number; offset: number } {
  const artwork = (tilePx * ICON_SPEC.artwork) / ICON_SPEC.canvas;
  const side = Math.round(artwork * share);
  return { side, offset: Math.round((tilePx - side) / 2) };
}

/** What is wrong with a proposed layout: a share outside the approved range, or a mark too small to read at this size. */
export function layoutProblems(tilePx: number, share: number): string[] {
  const out: string[] = [];
  if (share < ICON_SPEC.markShare.min || share > ICON_SPEC.markShare.max) out.push(`the mark is ${(share * 100).toFixed(1)}% of the tile; the approved range is ${ICON_SPEC.markShare.min * 100}-${ICON_SPEC.markShare.max * 100}%`);
  const { side } = markBox(tilePx, share);
  if (side < ICON_SPEC.minLegibleMarkPx) out.push(`at ${tilePx}px the mark is ${side}px across, under the ${ICON_SPEC.minLegibleMarkPx}px a mark needs to read`);
  return out;
}

/** The sizes where the mark is smaller than the legible minimum: the iconset's 16 px entry is the one to look at. */
export function smallSizeReport(): { px: number; markSide: number; legible: boolean }[] {
  return [...new Set(ICONSET.map((i) => i.px))].sort((a, b) => a - b).map((px) => {
    const { side } = markBox(px);
    return { px, markSide: side, legible: side >= ICON_SPEC.minLegibleMarkPx };
  });
}

/** Reads an RGBA buffer's alpha: how many pixels are fully transparent, solid, or in between (the edge), and whether the edge is only an outline. */
export function alphaReport(rgba: Uint8Array): { transparent: number; solid: number; edge: number; edgeShareOfMark: number } {
  let transparent = 0;
  let solid = 0;
  let edge = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    const a = rgba[i]!;
    if (a < ICON_SPEC.edge.low) transparent += 1;
    else if (a > ICON_SPEC.edge.high) solid += 1;
    else edge += 1;
  }
  const mark = solid + edge;
  return { transparent, solid, edge, edgeShareOfMark: mark === 0 ? 0 : edge / mark };
}

export function alphaProblems(report: { solid: number; edgeShareOfMark: number }): string[] {
  const out: string[] = [];
  if (report.solid === 0) out.push('the mark has no solid pixel');
  if (report.edgeShareOfMark > ICON_SPEC.maxEdgeShare) out.push(`${(report.edgeShareOfMark * 100).toFixed(1)}% of the mark is semi-transparent; more than the ${ICON_SPEC.maxEdgeShare * 100}% an anti-aliased outline needs, so there are stray or hazy pixels`);
  return out;
}
