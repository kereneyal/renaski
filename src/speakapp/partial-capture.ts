/*
 * What can be said, without a word of the reply, about a debrief reply that ended at the output limit.
 * Pure: it reads the partial text and returns field names, counts and offsets only, so the numbers can
 * go in a log or a report while the text itself goes to a private file (scripts/debrief-diagnostic-once.ts).
 *
 * Only the debrief's own top-level field names are ever reported; any other key a model wrote is "other".
 */

export const DEBRIEF_FIELDS = ['overview', 'questionsAsked', 'terms', 'followUpItems', 'feedbackItems', 'factSuggestions', 'intelligence'] as const;
const LEGACY_FIELDS = ['feedback', 'followUps'] as const;
const KNOWN = new Set<string>([...DEBRIEF_FIELDS, ...LEGACY_FIELDS]);

export interface PartialField {
  /** A known field name, or "other". */
  field: string;
  kind: 'string' | 'array' | 'object' | 'other';
  /** The value reached its end before the cut. */
  complete: boolean;
  /** Characters of the value so far (a string's length, an array's or object's source length). */
  chars: number;
  /** Items finished so far, for an array; null otherwise. */
  items: number | null;
  startOffset: number;
  endOffset: number | null;
}

export interface PartialReport {
  chars: number;
  outputTokens: number;
  /** The output budget the call had. */
  budget: number;
  /** Characters per output token actually seen: the figure the estimate in output-plan.ts should be held to. */
  charsPerToken: number;
  fields: PartialField[];
  /** The field being written when the reply stopped, or null. */
  openField: string | null;
  insideString: boolean;
  depthAtCut: number;
  /** Debrief fields (of the seven asked) that reached their end. */
  completedFields: number;
  expectedFields: number;
  /** Fields of the seven the reply never started. */
  missingFields: string[];
  legacyFields: string[];
}

/** Read a possibly truncated JSON object's top level: which fields finished, how big each is. Never throws. */
export function describePartial(text: string, outputTokens: number, budget: number): PartialReport {
  const fields: PartialField[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  let current: { f: PartialField; commas: number; hasItem: boolean } | null = null;
  // A string at depth 1 followed by ":" is a key.
  let pendingKey: { name: string; at: number } | null = null;
  let expectKeyEnd = false;

  const closeCurrent = (end: number): void => {
    if (!current) return;
    current.f.complete = true;
    current.f.endOffset = end;
    current.f.chars = end - current.f.startOffset;
    if (current.f.kind === 'array') current.f.items = current.hasItem ? current.commas + 1 : 0;
    current = null;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') {
        inString = false;
        if (depth === 1 && !current && !pendingKey) {
          const name = text.slice(stringStart + 1, i);
          pendingKey = { name: KNOWN.has(name) ? name : 'other', at: i };
          expectKeyEnd = true;
        } else if (depth === 1 && current && current.f.kind === 'string') {
          closeCurrent(i + 1);
        }
      } else if (current && depth === 2 && current.f.kind === 'array') current.hasItem = true;
      continue;
    }
    if (ch === '"') {
      inString = true;
      stringStart = i;
      if (depth === 1 && pendingKey && !current) {
        // The value of the pending key is a string.
        current = { f: { field: pendingKey.name, kind: 'string', complete: false, chars: 0, items: null, startOffset: i, endOffset: null }, commas: 0, hasItem: false };
        fields.push(current.f);
        pendingKey = null;
      }
      if (current && depth === 2 && current.f.kind === 'array') current.hasItem = true;
      continue;
    }
    if (expectKeyEnd && ch === ':') { expectKeyEnd = false; continue; }
    if (ch === '{' || ch === '[') {
      if (depth === 1 && pendingKey && !current) {
        current = { f: { field: pendingKey.name, kind: ch === '[' ? 'array' : 'object', complete: false, chars: 0, items: null, startOffset: i, endOffset: null }, commas: 0, hasItem: false };
        fields.push(current.f);
        pendingKey = null;
      } else if (current && depth === 2 && current.f.kind === 'array') current.hasItem = true;
      depth++;
      continue;
    }
    if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 1 && current && current.f.kind !== 'string') closeCurrent(i + 1);
      continue;
    }
    if (ch === ',') {
      if (depth === 2 && current && current.f.kind === 'array') current.commas++;
      continue;
    }
    if (depth === 1 && pendingKey && !current && !/\s/.test(ch) && ch !== ':') {
      // A bare value (number, true, null) for the pending key.
      fields.push({ field: pendingKey.name, kind: 'other', complete: true, chars: 1, items: null, startOffset: i, endOffset: i + 1 });
      pendingKey = null;
    }
  }
  const open = current as { f: PartialField; commas: number; hasItem: boolean } | null;
  if (open) {
    open.f.chars = text.length - open.f.startOffset;
    if (open.f.kind === 'array') open.f.items = open.hasItem ? open.commas : 0;
  }
  const started = new Set(fields.map((f) => f.field));
  const complete = new Set(fields.filter((f) => f.complete).map((f) => f.field));
  return {
    chars: text.length,
    outputTokens,
    budget,
    charsPerToken: outputTokens > 0 ? Math.round((text.length / outputTokens) * 100) / 100 : 0,
    fields,
    openField: open ? open.f.field : null,
    insideString: inString,
    depthAtCut: depth,
    completedFields: DEBRIEF_FIELDS.filter((f) => complete.has(f)).length,
    expectedFields: DEBRIEF_FIELDS.length,
    missingFields: DEBRIEF_FIELDS.filter((f) => !started.has(f)),
    legacyFields: LEGACY_FIELDS.filter((f) => started.has(f)),
  };
}
