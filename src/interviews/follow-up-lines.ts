// ADR 1047: the person's approved follow-up notes, split into the candidate
// lines they can turn into local follow-up tasks. Pure — it reads only what is
// already stored on the round and invents nothing: every line it returns is a
// verbatim line the person reviewed and saved.

/** The longest a single follow-up line is offered as a task title. */
export const MAX_FOLLOW_UP_LINE = 200;
/** At most this many candidate lines, so a long note cannot flood the page. */
export const MAX_FOLLOW_UP_LINES = 20;

// A leading list marker a person or a model may have written: a bullet
// (-, *, •, ·, –, —), or a number/letter followed by . or ). Stripped so the
// task title reads as a plain sentence.
const LEADING_MARKER = /^\s*(?:[-*•·–—]|\d{1,3}[.)]|[a-z][.)])\s+/i;
// A note block header appendInterviewNote writes, e.g. "[SpeakApp abc123 · 2026-10-27]".
const SOURCE_HEADER = /^\s*\[[^\]]*\]\s*$/;

/** One line cleaned of its list marker and surrounding space; '' when nothing is left. */
function cleanLine(raw: string): string {
  const withoutMarker = raw.replace(LEADING_MARKER, '');
  const trimmed = withoutMarker.trim();
  return trimmed.length > MAX_FOLLOW_UP_LINE ? trimmed.slice(0, MAX_FOLLOW_UP_LINE).trim() : trimmed;
}

/**
 * The follow-up note split into candidate task lines: each non-empty line with
 * its list marker removed, source-header lines ("[SpeakApp …]") dropped,
 * duplicates removed (case- and space-insensitively), capped in length and
 * count. Returns [] for null, empty, or a note of only headers and blanks.
 */
export function followUpLines(note: string | null | undefined): string[] {
  if (!note) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of note.split(/\r?\n/)) {
    if (SOURCE_HEADER.test(raw)) continue;
    const line = cleanLine(raw);
    if (!line) continue;
    const key = line.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
    if (out.length >= MAX_FOLLOW_UP_LINES) break;
  }
  return out;
}

/**
 * Keep only the chosen titles that are genuine follow-up lines of this note, in
 * the note's own order. The guarantee for the route: a task title can never be
 * anything but a line the person reviewed and saved (ADR 1047, criterion 5).
 */
export function pickFollowUpLines(note: string | null | undefined, chosen: readonly string[]): string[] {
  const lines = followUpLines(note);
  const want = new Set(chosen.map((c) => c.trim()));
  return lines.filter((line) => want.has(line));
}

/** Keep only task titles not already present for this round (ADR 1051). */
export function missingFollowUpTitles(chosen: readonly string[], existing: readonly string[]): string[] {
  const already = new Set(existing);
  return chosen.filter((title) => !already.has(title));
}
