// ADR 1024 (backlog 30): a preview of a form the person is about to fill by
// hand. Pure: the fields are typed in as text, the answers come in as values,
// and nothing here opens a page, writes a row or submits anything. The person
// copies each answer into the real form themselves.

/** Longest label a field line may carry; a longer line is cut, never sent anywhere. */
const MAX_LABEL_CHARS = 300;
/** Most fields one preview holds; the rest of a long paste is left out and counted. */
export const MAX_FIELDS = 60;

const FIELD_KINDS = ['text', 'textarea', 'select', 'checkbox', 'file', 'other'] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export interface FormField {
  label: string;
  kind: FieldKind;
  required: boolean;
  /** The most characters the form accepts, when the line says so. */
  maxLength: number | null;
}

/** An answer the person has approved word for word. Only these may be filled. */
export interface ApprovedAnswer {
  id: number;
  question: string;
  text: string;
  /** Salary, work authorization, availability: read every word before it is pasted. */
  sensitive: boolean;
}

export type FieldStatus = 'filled' | 'sensitive' | 'empty';

export interface PlannedField extends FormField {
  status: FieldStatus;
  /** The approved words for the field; null when the person writes it. */
  value: string | null;
  answerId: number | null;
  overLimit: boolean;
}

export interface FieldParse {
  fields: FormField[];
  /** Lines past MAX_FIELDS, left out of the preview. */
  left: number;
}

const KIND_TAG = /\[(textarea|select|checkbox|file|text)\]/i;
const MAX_TAG = /\bmax\s+(\d{1,5})\b/i;

/**
 * One field per line: `Label text * [textarea] max 500`. A `*` makes the field
 * required; the bracketed tag says what kind of box it is (a text box when it
 * has none); `max N` gives the form's limit. Blank lines are skipped.
 */
export function parseFormLines(text: string): FieldParse {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const fields: FormField[] = [];
  for (const line of lines.slice(0, MAX_FIELDS)) {
    const kindTag = KIND_TAG.exec(line)?.[1]?.toLowerCase() as FieldKind | undefined;
    const maxTag = MAX_TAG.exec(line);
    const label = line
      .replace(KIND_TAG, '')
      .replace(MAX_TAG, '')
      .replace(/\*/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_LABEL_CHARS);
    if (label === '') continue;
    fields.push({
      label,
      kind: kindTag ?? 'text',
      required: line.includes('*'),
      maxLength: maxTag ? Number(maxTag[1]) : null,
    });
  }
  return { fields, left: Math.max(0, lines.length - MAX_FIELDS) };
}

/** A label as the matcher compares it: case, accents, punctuation and spacing set aside. */
export function normaliseLabel(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Each field gets the approved answer whose question reads the same once both
 * sides are normalised. Never a fuzzy guess: a field with no exact question
 * stays for the person to write. A sensitive answer is filled in the preview
 * but flagged, so it is read before it is pasted.
 */
export function planFill(fields: readonly FormField[], answers: readonly ApprovedAnswer[]): PlannedField[] {
  const byQuestion = new Map<string, ApprovedAnswer>();
  for (const a of answers) {
    const key = normaliseLabel(a.question);
    if (key !== '' && !byQuestion.has(key)) byQuestion.set(key, a);
  }
  return fields.map((field) => {
    const answer = byQuestion.get(normaliseLabel(field.label)) ?? null;
    const overLimit = answer !== null && field.maxLength !== null && answer.text.length > field.maxLength;
    const status: FieldStatus = answer === null ? 'empty' : answer.sensitive ? 'sensitive' : 'filled';
    return {
      ...field,
      status,
      value: answer?.text ?? null,
      answerId: answer?.id ?? null,
      overLimit,
    };
  });
}

export interface FillCounts {
  filled: number;
  sensitive: number;
  empty: number;
  overLimit: number;
  required: number;
}

export function fillCounts(planned: readonly PlannedField[]): FillCounts {
  return {
    filled: planned.filter((p) => p.status === 'filled').length,
    sensitive: planned.filter((p) => p.status === 'sensitive').length,
    empty: planned.filter((p) => p.status === 'empty').length,
    overLimit: planned.filter((p) => p.overLimit).length,
    required: planned.filter((p) => p.required).length,
  };
}
