import { z } from 'zod';
import type { WorkplaceCode } from '../location';

/*
 * A person's corrections to a stored posting (ADR 1076), pure. A posting is
 * imported as its source wrote it; when the source got a fact wrong (the
 * company, the country, the title), the person corrects it on the job page.
 * The correction is written straight into the job's own columns, so every
 * reader — the filter, the classifier, the facets, the comparison — sees the
 * corrected value without knowing about corrections. What this module keeps
 * beside it, in `Job.manualEdits`:
 *
 *   - the value the source gave each corrected field, so it can be restored;
 *   - when each was corrected (the activity log holds who and which fields);
 *   - whether the fit score predates a correction it depends on
 *     (`scorePendingSince`), until a re-score clears it;
 *   - when the posting's own words (title, description) last changed, which
 *     the comparison's keyword frame reads as "posting changed".
 *
 * A corrected field is the person's from then on: a source refresh that
 * would rewrite it (France Travail's daily mirror, the comp sync, a
 * re-pull script, the classifier's reading of the place) leaves it alone
 * through `keepEdited` / `placeLocked`. Nothing here merges two jobs,
 * renames a company row, or touches an application, a stage or a status.
 */

/** The fields a person may correct; ids, the source row, dates and the verdicts stay the system's. */
export const EDIT_FIELDS = ['title', 'employer', 'location', 'workplace', 'countries', 'regions', 'url', 'description'] as const;
export type EditField = (typeof EDIT_FIELDS)[number];

/**
 * The fields the fit score reads. The classifier is shown the title, the
 * company, the place and the text (classifier.ts:classifyJob), and the
 * location verdict reads the place columns; the posting's link is read by no
 * score — only by the apply-link flags, which are recomputed by code.
 */
const SCORING_FIELDS: ReadonlySet<EditField> = new Set(['title', 'employer', 'location', 'workplace', 'countries', 'regions', 'description']);
/** The place columns: one corrected, the classifier's reading of the place is no longer written over them. */
const PLACE_FIELDS: readonly EditField[] = ['location', 'workplace', 'countries', 'regions'];
/** The posting's own words: a comparison built on the old ones reads as stale. */
const POSTING_FIELDS: readonly EditField[] = ['title', 'description'];

/** A job's editable values, as its columns hold them. */
export interface EditableJob {
  title: string;
  employer: string | null;
  location: string;
  workplace: WorkplaceCode;
  countries: string[];
  regions: string[];
  url: string;
  description: string;
}

type FieldValue = EditableJob[EditField];

const EntrySchema = z.object({
  original: z.union([z.string(), z.array(z.string()), z.null()]),
  editedAt: z.string(),
});

const ManualEditsSchema = z.object({
  v: z.literal(1),
  fields: z.partialRecord(z.enum(EDIT_FIELDS), EntrySchema),
  scorePendingSince: z.string().nullable(),
  postingChangedAt: z.string().nullable(),
});
export type ManualEdits = z.infer<typeof ManualEditsSchema>;

const NO_EDITS: ManualEdits = { v: 1, fields: {}, scorePendingSince: null, postingChangedAt: null };

/** The stored column as edits; NULL or anything out of shape reads as none. */
export function readManualEdits(value: unknown): ManualEdits {
  const parsed = ManualEditsSchema.safeParse(value);
  return parsed.success ? parsed.data : NO_EDITS;
}

/** No correction, no pending score and no posting change: the column can go back to NULL. */
export function isEmpty(edits: ManualEdits): boolean {
  return Object.keys(edits.fields).length === 0 && edits.scorePendingSince === null && edits.postingChangedAt === null;
}

/** The corrected fields, in the form's order. */
export function editedFields(edits: ManualEdits): EditField[] {
  return EDIT_FIELDS.filter((f) => edits.fields[f] !== undefined);
}

/** True while the stored fit score predates a correction it depends on. */
export function scorePending(edits: ManualEdits): boolean {
  return edits.scorePendingSince !== null;
}

/** A place column was corrected: the classifier's reading of the place must not be written over it. */
export function placeLocked(edits: ManualEdits): boolean {
  return PLACE_FIELDS.some((f) => edits.fields[f] !== undefined);
}

/** When the posting's own words last changed by a correction; null = never. */
export function postingChangedAt(edits: ManualEdits): Date | null {
  return edits.postingChangedAt === null ? null : new Date(edits.postingChangedAt);
}

/** True when the change touches a field the fit score reads. */
export function affectsScore(fields: readonly EditField[]): boolean {
  return fields.some((f) => SCORING_FIELDS.has(f));
}

function same(a: FieldValue | undefined, b: FieldValue | undefined): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    const sorted = [...b].sort();
    return [...a].sort().every((x, i) => x === sorted[i]);
  }
  return (a ?? null) === (b ?? null);
}

/** A fingerprint of the editable values, so a save made over a page drawn before another change is refused. */
export function editBase(job: EditableJob): string {
  const text = EDIT_FIELDS.map((f) => JSON.stringify(job[f])).join('\u0000');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

export interface EditPlan {
  /** The fields whose value changes. */
  changed: EditField[];
  /** The columns to write: the changed fields' new values. */
  data: Partial<EditableJob>;
  /** `Job.manualEdits` after the change. */
  edits: ManualEdits;
  /** The change touches a field the fit score reads. */
  scoring: boolean;
}

/**
 * What saving the form does. A field corrected for the first time keeps the
 * source's value as its original; one corrected again keeps the first
 * original; one set back to its original is no longer a correction.
 */
export function planEdit(before: EditableJob, after: EditableJob, edits: ManualEdits, now: Date): EditPlan {
  const changed = EDIT_FIELDS.filter((f) => !same(before[f], after[f]));
  const fields = { ...edits.fields };
  const data: Partial<EditableJob> = {};
  for (const f of changed) {
    (data as Record<EditField, FieldValue>)[f] = after[f];
    const original = fields[f]?.original ?? before[f];
    if (same(original, after[f])) delete fields[f];
    else fields[f] = { original, editedAt: now.toISOString() };
  }
  const scoring = affectsScore(changed);
  const stamp = now.toISOString();
  return {
    changed,
    data,
    scoring,
    edits: {
      v: 1,
      fields,
      scorePendingSince: scoring ? stamp : edits.scorePendingSince,
      postingChangedAt: changed.some((f) => POSTING_FIELDS.includes(f)) ? stamp : edits.postingChangedAt,
    },
  };
}

/** Put one corrected field back to the value its source gave; null when that field holds no correction. */
export function planRestore(current: EditableJob, edits: ManualEdits, field: EditField, now: Date): EditPlan | null {
  const entry = edits.fields[field];
  if (!entry) return null;
  const after = { ...current, [field]: entry.original } as EditableJob;
  const plan = planEdit(current, after, edits, now);
  const fields = { ...plan.edits.fields };
  delete fields[field];
  return { ...plan, edits: { ...plan.edits, fields } };
}

/** The edits once a fresh verdict was stored: the score is current again. */
export function scoredNow(edits: ManualEdits): ManualEdits {
  return { ...edits, scorePendingSince: null };
}

/**
 * A source's fresh values minus the ones the person corrected: what a refresh
 * may write. The corrected columns stay as the person left them; their
 * original is not updated either, so Restore gives back what was imported
 * when the correction was made.
 */
export function keepEdited<T extends Record<string, unknown>>(fresh: T, edits: ManualEdits): Partial<T> {
  const out: Record<string, unknown> = { ...fresh };
  for (const f of editedFields(edits)) {
    delete out[f];
    for (const column of DERIVED[f] ?? []) delete out[column];
  }
  // A place is read as one: a refresh must not pair the person's location with the source's countries.
  if (placeLocked(edits)) for (const column of [...PLACE_FIELDS, 'locationSource']) delete out[column];
  return out as Partial<T>;
}

/** Columns written from a field, which follow it: a refresh may not write them past a correction either. */
const DERIVED: Partial<Record<EditField, readonly string[]>> = {
  employer: ['employerKey'],
  description: ['descriptionSimhash'],
};

/** The value a corrected field had before the correction, as the form shows it. */
export function originalOf(edits: ManualEdits, field: EditField): FieldValue | undefined {
  return edits.fields[field]?.original as FieldValue | undefined;
}

/** A job's editable values, read off its row. */
export function editableOf(job: EditableJob): EditableJob {
  return {
    title: job.title,
    employer: job.employer,
    location: job.location,
    workplace: job.workplace,
    countries: [...job.countries],
    regions: [...job.regions],
    url: job.url,
    description: job.description,
  };
}

/** The edits with one field's correction forgotten: its column holds the source's value again. */
export function forget(edits: ManualEdits, field: EditField): ManualEdits {
  const fields = { ...edits.fields };
  delete fields[field];
  return { ...edits, fields };
}
