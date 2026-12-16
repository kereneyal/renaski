import type { JsonResume } from '../resume/json-resume';
import { metricsIn, normalizeFields, textKey, type ClaimFields } from './model';

/*
 * A resume broken into draft claims (ADR 1006, backlog P0-9). Pure, and no
 * AI: every claim's text is copied from the resume's own structure
 * (structure-from-text.ts or the stored, anchored structure), so nothing here
 * can invent a fact. Each one lands as a draft for the person to verify, edit
 * or reject; the resume line it came from is its evidence.
 */

export interface DraftClaim {
  fields: ClaimFields;
  key: string;
  /** How sure the reader is that it read the line whole: lower for a fragment. */
  confidence: number;
}

const SHORT_FRAGMENT = 12;
/** A sentence shorter than this is a heading or a name, not a fact. */
const MIN_SENTENCE = 25;

function span(start: string | null, end: string | null): string {
  if (!start && !end) return '';
  return ` (${start ?? '?'}–${end ?? '?'})`;
}

function base(type: ClaimFields['type'], text: string, source: string, quote: string): ClaimFields {
  return {
    type,
    canonicalText: text,
    employer: null,
    role: null,
    project: null,
    startDate: null,
    endDate: null,
    metrics: metricsIn(text),
    skills: [],
    evidence: [{ kind: 'resume', source, quote }],
    approvedVariants: [],
    sensitivity: 'normal',
    externalUseAllowed: true,
  };
}

/** The skills of the resume that a line names, as the resume spells them. */
function skillsNamed(text: string, vocabulary: readonly string[]): string[] {
  const lower = text.toLowerCase();
  return vocabulary.filter((s) => {
    const k = s.toLowerCase();
    const at = lower.indexOf(k);
    if (at < 0) return false;
    const before = lower[at - 1];
    const after = lower[at + k.length];
    const boundary = (ch: string | undefined) => ch === undefined || !/[\p{L}\p{N}]/u.test(ch);
    return boundary(before) && boundary(after);
  });
}

export function claimsFromResume(resume: JsonResume, source: string): DraftClaim[] {
  const vocabulary = [...new Set(resume.skills.flatMap((g) => g.keywords))];
  const out: ClaimFields[] = [];

  for (const w of resume.work) {
    const role = w.position;
    const employer = w.name;
    if (role || employer) {
      const text = `${[role, employer].filter(Boolean).join(' at ')}${span(w.startDate, w.endDate)}`;
      out.push({ ...base('experience', text, source, [role, employer, w.startDate, w.endDate].filter(Boolean).join(' · ')), employer, role, startDate: w.startDate, endDate: w.endDate, metrics: [] });
    }
    for (const h of [...(w.summary ? [w.summary] : []), ...w.highlights]) {
      out.push({ ...base('achievement', h, source, h), employer, role, startDate: w.startDate, endDate: w.endDate, skills: skillsNamed(h, vocabulary) });
    }
  }
  for (const e of resume.education) {
    const what = [e.studyType, e.area].filter(Boolean).join(', ');
    const text = `${[what, e.institution].filter(Boolean).join(' — ')}${span(e.startDate, e.endDate)}`;
    if (text.trim()) out.push({ ...base('education', text, source, text), startDate: e.startDate, endDate: e.endDate, metrics: [] });
  }
  for (const c of resume.certificates) {
    if (!c.name) continue;
    const text = [c.name, c.issuer, c.date].filter(Boolean).join(' · ');
    out.push({ ...base('certification', text, source, text), startDate: c.date, metrics: [] });
  }
  for (const p of resume.projects) {
    if (!p.name) continue;
    const text = p.description ? `${p.name}: ${p.description}` : p.name;
    out.push({ ...base('project', text, source, text), project: p.name, skills: skillsNamed(text, vocabulary) });
    for (const h of p.highlights) out.push({ ...base('achievement', h, source, h), project: p.name, skills: skillsNamed(h, vocabulary) });
  }
  for (const s of vocabulary) out.push({ ...base('skill', s, source, s), skills: [s], metrics: [] });
  for (const l of resume.languages) {
    if (!l.language) continue;
    const text = l.fluency ? `${l.language} (${l.fluency})` : l.language;
    out.push({ ...base('language', text, source, text), metrics: [] });
  }

  const seen = new Set<string>();
  const drafts: DraftClaim[] = [];
  for (const fields of out) {
    const key = textKey(fields.canonicalText);
    if (seen.has(key)) continue;
    seen.add(key);
    drafts.push({ fields: normalizeFields(fields), key, confidence: fields.canonicalText.length < SHORT_FRAGMENT && fields.type === 'achievement' ? 0.4 : 0.8 });
  }
  return drafts;
}

const BULLET = /^\s*(?:[•●▪◦‣∙·*–—-]|\d{1,2}[.)])\s+(.+)$/u;

/**
 * The bullet lines of a resume as achievement drafts — what a resume the
 * structure reader could not section yields (a Hebrew one, before its
 * headings are known; a free-form one). Lower confidence: no role or
 * employer is attached, the person adds them.
 */
function claimsFromLines(text: string, source: string): DraftClaim[] {
  const seen = new Set<string>();
  const drafts: DraftClaim[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = BULLET.exec(raw);
    const line = m?.[1]?.trim();
    if (!line || line.length < SHORT_FRAGMENT) continue;
    const key = textKey(line);
    if (seen.has(key)) continue;
    seen.add(key);
    drafts.push({ fields: normalizeFields(base('achievement', line, source, line)), key, confidence: 0.5 });
  }
  if (drafts.length > 0) return drafts;
  // Prose with no bullet at all: its sentences, as the least certain drafts.
  for (const sentence of text.replace(/\s*\n\s*/g, ' ').split(/(?<=[.!?])\s+/)) {
    const line = sentence.trim();
    if (line.length < MIN_SENTENCE) continue;
    const key = textKey(line);
    if (seen.has(key)) continue;
    seen.add(key);
    drafts.push({ fields: normalizeFields(base('other', line, source, line)), key, confidence: 0.3 });
  }
  return drafts;
}

/** The drafts of a resume: its structure, and its bullet lines when the structure found no role. */
export function draftsForResume(resume: JsonResume, text: string, source: string): DraftClaim[] {
  const structured = claimsFromResume(resume, source);
  if (resume.work.length > 0) return structured;
  const keys = new Set(structured.map((d) => d.key));
  return [...structured, ...claimsFromLines(text, source).filter((d) => !keys.has(d.key))];
}
