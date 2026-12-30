import { z } from 'zod';
import { metricsIn, type Metric } from '../claims/model';
import { titleHasKeyword } from '../filter';

/*
 * Career Master (ADR 1039): the person's own canonical career source — a
 * DOCX import or pasted text — and the structured items read out of it.
 * Pure.
 *
 * The rule that matters most: a target, a KPI, a plan or a proposal is never
 * the same thing as an achieved result (spec: "אין להפוך יעד, תכנון או KPI
 * לתוצאה שהושגה"). That is not a prompt instruction here — there is no
 * prompt, no AI call, nothing that reads this module's output and might
 * ignore it. `isAchievedResult` is the one function that decides which
 * evidence levels count as an achieved result, and `usableAsResumeFact` is
 * the one gate every caller (the Career Master page, the tailoring
 * advisory) must read before treating an item as something a resume may
 * state as fact. An item lands `status: 'draft'` from extraction always —
 * nothing here, or in the store, ever sets `confirmed` on its own; only the
 * person's own action (a POST on the Career Master page) can.
 */

export const ITEM_KINDS = ['role', 'achievement', 'project', 'expertise', 'skill', 'metric', 'context', 'other'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/**
 * - verified: corroborated by more than the person's own say-so (a report, an audit, multiple sources).
 * - user_confirmed: the person stated it directly; no independent corroboration recorded.
 * - target_kpi: a goal, a KPI or a planned figure — never an achieved result.
 * - strategy_proposal: a strategy, a roadmap item or a proposal — work planned or pitched, not proven delivered.
 * - gap: open, unconfirmed, or missing the detail needed to use it.
 */
export const EVIDENCE_LEVELS = ['verified', 'user_confirmed', 'target_kpi', 'strategy_proposal', 'gap'] as const;
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];

export const ITEM_STATUSES = ['draft', 'confirmed', 'rejected'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

const READINESS_STATES = ['draft', 'ready'] as const;
export type Readiness = (typeof READINESS_STATES)[number];

/**
 * Whether an evidence level may ever be presented as something that
 * happened, rather than something aimed at, proposed, or still open. This is
 * the one place that decision is made — nowhere else in this module, the
 * store, or a page may treat a target/KPI/strategy/gap item as achieved.
 */
export function isAchievedResult(level: EvidenceLevel): boolean {
  return level === 'verified' || level === 'user_confirmed';
}

/** An item a resume suggestion may quote as fact: the person has reviewed it, and it is not a target, a plan, or a gap. */
export function usableAsResumeFact(item: { status: ItemStatus; evidenceLevel: EvidenceLevel }): boolean {
  return item.status === 'confirmed' && isAchievedResult(item.evidenceLevel);
}

const MAX_TEXT = 2_000;
const MAX_FIELD = 200;
const MAX_LIST = 40;
const MAX_FILENAME = 200;

const optionalLine = z
  .string()
  .trim()
  .max(MAX_FIELD)
  .nullish()
  .transform((v) => (v ? v : null));

const CareerItemFieldsSchema = z.object({
  kind: z.enum(ITEM_KINDS),
  text: z.string().trim().min(1).max(MAX_TEXT),
  evidenceLevel: z.enum(EVIDENCE_LEVELS),
  employer: optionalLine,
  role: optionalLine,
  startDate: optionalLine,
  endDate: optionalLine,
  context: z
    .string()
    .trim()
    .max(MAX_TEXT)
    .nullish()
    .transform((v) => (v ? v : null)),
  skills: z.array(z.string().trim().min(1).max(MAX_FIELD)).max(MAX_LIST).default([]),
});
export type CareerItemFields = z.infer<typeof CareerItemFieldsSchema>;

export type CareerItemField = keyof CareerItemFields;
export type ItemFormResult = { ok: true; fields: CareerItemFields } | { ok: false; field: CareerItemField };

const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const skillsOf = (v: unknown): string[] => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);

/** A manually-typed item form, read whole. The person's own entry: skills are a comma list. */
export function itemFromForm(form: Record<string, unknown>): ItemFormResult {
  const parsed = CareerItemFieldsSchema.safeParse({
    kind: text(form.kind) || 'other',
    text: text(form.text) ?? '',
    evidenceLevel: text(form.evidenceLevel) || 'gap',
    employer: text(form.employer),
    role: text(form.role),
    startDate: text(form.startDate),
    endDate: text(form.endDate),
    context: text(form.context),
    skills: skillsOf(form.skills),
  });
  if (!parsed.success) return { ok: false, field: (parsed.error.issues[0]?.path[0] as CareerItemField | undefined) ?? 'text' };
  return { ok: true, fields: parsed.data };
}

/** The form as typed, for drawing it again after a refusal. */
export function itemDraft(form: Record<string, unknown>): CareerItemFields {
  const kind = text(form.kind);
  const level = text(form.evidenceLevel);
  return {
    kind: (ITEM_KINDS as readonly string[]).includes(kind ?? '') ? (kind as ItemKind) : 'other',
    text: (text(form.text) ?? '').slice(0, MAX_TEXT),
    evidenceLevel: (EVIDENCE_LEVELS as readonly string[]).includes(level ?? '') ? (level as EvidenceLevel) : 'gap',
    employer: (text(form.employer) ?? '').trim().slice(0, MAX_FIELD) || null,
    role: (text(form.role) ?? '').trim().slice(0, MAX_FIELD) || null,
    startDate: (text(form.startDate) ?? '').trim().slice(0, MAX_FIELD) || null,
    endDate: (text(form.endDate) ?? '').trim().slice(0, MAX_FIELD) || null,
    context: (text(form.context) ?? '').slice(0, MAX_TEXT) || null,
    skills: skillsOf(form.skills),
  };
}

export function blankItem(): CareerItemFields {
  return { kind: 'achievement', text: '', evidenceLevel: 'gap', employer: null, role: null, startDate: null, endDate: null, context: null, skills: [] };
}

/** A pasted or imported source, read whole: at most this many characters, at most this long a name. */
export const MAX_SOURCE_TEXT = 400_000;
const MAX_ITEMS_PER_SOURCE = 400;

export function sanitizeFilename(name: string | null | undefined): string | null {
  const v = (name ?? '').trim().slice(0, MAX_FILENAME);
  return v || null;
}

/** A draft item read off the source text, before the person has looked at it. */
export interface DraftItem {
  kind: ItemKind;
  text: string;
  evidenceLevel: EvidenceLevel;
  employer: string | null;
  role: string | null;
  startDate: string | null;
  endDate: string | null;
  context: string | null;
  metrics: Metric[];
  skills: string[];
  sourceQuote: string;
}

const BULLET = /^\s*(?:[•●▪◦‣∙·*]|[–—-](?=\s)|\d{1,2}[.)])\s+(.+)$/u;
/** "Company — Role" or "Company | Role" on one line. */
const ROLE_LINE = /^\s*([^|–—]{2,80})\s*(?:[|–—])\s*([^|–—]{2,80})\s*$/u;
const DATE_RANGE = /\b((?:19|20)\d{2}|[A-Za-z]+\s+(?:19|20)\d{2})\s*[–—-]\s*((?:19|20)\d{2}|[A-Za-z]+\s+(?:19|20)\d{2}|Present|present|Current|current)\b/u;
/** A money or percentage figure: the signal that a line is worth reading as a metric-bearing fact. */
const HAS_METRIC = /[$€£₪]\s?\d|\d\s?%|\d,\d{3}/u;
/** The shortest a free-text sentence must be before it is read as an item at all. */
const MIN_FREEFORM = 40;

/*
 * Career Master is a specified format (ADR 1039): numbered `## SECTION N`
 * parts, a few of which hold career facts and the rest of which are
 * instructions, metadata and positioning advice. The earlier extractor read
 * EVERY line over twenty characters as an item, so a real document's headers,
 * table-label rows ("Company | Role | Dates"), metadata ("Version | 1.9") and
 * "How to Use" prose all became achievements, and a stray "verified" two
 * lines away promoted them. This reads the structure instead: only the
 * content sections, only their item blocks and table data rows, and the
 * evidence level only from a block's own explicit annotation line — never
 * from the wording of the fact, and never from a word floating nearby.
 */

/** Which kind of career fact a section holds; everything not named here is skipped. */
type SectionMode = 'roles' | 'achievements' | 'projects' | 'capabilities' | 'education' | 'skip';

const SECTION_TITLES: { re: RegExp; mode: Exclude<SectionMode, 'skip'> }[] = [
  { re: /detailed role records/i, mode: 'roles' },
  { re: /achievement evidence bank/i, mode: 'achievements' },
  { re: /products?\b.*\binitiatives\b.*\bcatalog/i, mode: 'projects' },
  { re: /capability map/i, mode: 'capabilities' },
  { re: /education\b.*\bcertifications|certifications\b.*\blanguages/i, mode: 'education' },
];

/** The heading text of a markdown header line (`## X` → `X`), or null if the line is not one. */
function headerText(line: string): string | null {
  const m = /^#{1,6}\s+(.*)$/.exec(line.trim());
  return m ? m[1]!.trim() : null;
}

function sectionModeOf(title: string): Exclude<SectionMode, 'skip'> | null {
  for (const { re, mode } of SECTION_TITLES) if (re.test(title)) return mode;
  return null;
}

/**
 * A block's own evidence annotation, as the Career Master writes it: a line
 * that STARTS with the register's level word, set off by `|` or `:` (e.g.
 * "Verified | Evidence strength: High"). This is the source's explicit label,
 * not the word "verified" appearing somewhere in a sentence — the second is
 * exactly what must never promote an item. A block with no such line is `gap`.
 */
const EVIDENCE_MARKERS: { re: RegExp; level: EvidenceLevel }[] = [
  { re: /^(?:verified|canonical)\b/i, level: 'verified' },
  { re: /^(?:user[\s-]?confirmed|approved)\b/i, level: 'user_confirmed' },
  { re: /^(?:kpis?|targets?|goals?)\b/i, level: 'target_kpi' },
  { re: /^(?:proposal|strategy|roadmap)\b/i, level: 'strategy_proposal' },
  { re: /^(?:gap|pending|unverified|not yet|not recorded)\b/i, level: 'gap' },
];

function isMarkerLine(line: string): boolean {
  return (line.includes('|') || /:/.test(line)) && EVIDENCE_MARKERS.some(({ re }) => re.test(line));
}

function blockLevel(body: readonly string[]): EvidenceLevel {
  for (const line of body) {
    if (!isMarkerLine(line)) continue;
    for (const { re, level } of EVIDENCE_MARKERS) if (re.test(line)) return level;
  }
  return 'gap';
}

/** The value after a labelled body line ("Result 3 days" → "3 days"), across a set of labels. */
function fieldValue(body: readonly string[], labels: readonly string[]): string | null {
  for (const line of body) {
    for (const label of labels) {
      const re = new RegExp(`^${label}\\b[:\\s]\\s*(.+)$`, 'i');
      const m = re.exec(line);
      if (m && m[1]!.trim()) return m[1]!.trim();
    }
  }
  return null;
}

/** The labels a Career Master table puts in its header row — a row made only of these is not data. */
const TABLE_LABELS = new Set(
  [
    'product or initiative', 'company', 'purpose', 'evidence or outcome', 'capability', 'proof',
    'where demonstrated', 'program or degree', 'institution', 'year', 'document field', 'value',
    'step', 'action', 'role', 'dates', 'location', 'status', 'area', 'tools or methods',
  ].map((s) => s.toLowerCase()),
);

function isLabelRow(cells: readonly string[]): boolean {
  return cells.length >= 2 && cells.every((c) => TABLE_LABELS.has(c.toLowerCase()));
}

function clip(s: string): string {
  return s.slice(0, MAX_TEXT).trim();
}

function roleItem(header: string, body: readonly string[]): DraftItem {
  const parts = header.split('|').map((s) => s.trim());
  const employer = parts[0] || null;
  const role = parts.slice(1).join(' | ').trim() || null;
  const dateLine = body.find((l) => DATE_RANGE.test(l)) ?? '';
  const dm = DATE_RANGE.exec(dateLine);
  const content = body.filter((l) => !isMarkerLine(l) && l !== dateLine);
  const outcomes = fieldValue(body, ['outcomes and proof', 'outcomes', 'scope']) ?? content.join(' ');
  const text = [role, employer].filter(Boolean).join(' — ') || header;
  return {
    kind: 'role',
    text: clip(text),
    evidenceLevel: blockLevel(body),
    employer,
    role,
    startDate: dm?.[1] ?? null,
    endDate: dm?.[2] ?? null,
    context: clip(content.join(' ')) || null,
    metrics: metricsIn(outcomes),
    skills: [],
    sourceQuote: clip(header),
  };
}

function achievementItem(header: string, body: readonly string[]): DraftItem {
  const title = header.replace(/^A\d+\s*\|\s*/i, '').trim() || header;
  const company = fieldValue(body, ['company', 'employer']);
  const result = fieldValue(body, ['result', 'outcome']) ?? '';
  const content = body.filter((l) => !isMarkerLine(l));
  return {
    kind: 'achievement',
    text: clip(title),
    evidenceLevel: blockLevel(body),
    employer: company,
    role: null,
    startDate: null,
    endDate: null,
    context: clip(content.join(' ')) || null,
    metrics: metricsIn(`${title} ${result} ${content.join(' ')}`),
    skills: [],
    sourceQuote: clip(header),
  };
}

function tableRowItem(mode: 'projects' | 'capabilities' | 'education', cells: readonly string[]): DraftItem | null {
  const name = cells[0]?.trim();
  if (!name || name.length < 2) return null;
  const rest = cells.slice(1).map((c) => c.trim()).filter(Boolean);
  const base = { evidenceLevel: 'gap' as EvidenceLevel, role: null, startDate: null, endDate: null, skills: [], sourceQuote: clip(cells.join(' | ')) };
  if (mode === 'projects') {
    return { ...base, kind: 'project', text: clip(name), employer: cells[1]?.trim() || null, context: clip(cells.slice(2).join(' — ')) || null, metrics: metricsIn(cells.join(' ')) };
  }
  if (mode === 'capabilities') {
    return { ...base, kind: 'expertise', text: clip(name), employer: null, context: clip(rest.join(' — ')) || null, metrics: metricsIn(cells.join(' ')) };
  }
  const year = cells.find((c) => /\b(19|20)\d{2}\b/.test(c)) ?? null;
  return { ...base, kind: 'context', text: clip(name), employer: cells[1]?.trim() || null, context: clip(rest.join(' — ')) || null, metrics: [], startDate: year, endDate: year };
}

/** A one-line fact under Education ("Hebrew — Native", "Israeli and Polish citizenship"). */
function factItem(line: string): DraftItem | null {
  if (line.length < 4) return null;
  return { kind: 'context', text: clip(line), evidenceLevel: 'gap', employer: null, role: null, startDate: null, endDate: null, context: null, metrics: [], skills: [], sourceQuote: clip(line) };
}

/**
 * The normalised text that makes two items the same fact; keeps the first seen. Letters, marks and digits
 * of every script count (#213): an a–z-only key read two different Hebrew items as one and dropped the second.
 */
function dedupeKey(item: DraftItem): string {
  return `${item.kind}:${item.text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()}`;
}

function dedupeItems(items: readonly DraftItem[]): DraftItem[] {
  const seen = new Set<string>();
  const out: DraftItem[] = [];
  for (const item of items) {
    const key = dedupeKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * The structured read: walk the sections, keep only the content ones, and
 * turn each item block or table data row into one item. A `## SECTION N`
 * divider or an unknown subheading drops back to `skip`, so instructions,
 * metadata and positioning advice contribute nothing.
 */
function parseStructured(lines: readonly string[]): DraftItem[] {
  const out: DraftItem[] = [];
  let mode: SectionMode = 'skip';
  let block: { header: string; body: string[] } | null = null;
  let sawTableHeader = false;

  const flushBlock = () => {
    if (block && mode === 'roles') out.push(roleItem(block.header, block.body));
    else if (block && mode === 'achievements') out.push(achievementItem(block.header, block.body));
    block = null;
  };

  for (const raw of lines) {
    const header = headerText(raw);
    if (header !== null) {
      flushBlock();
      if (/^section\b/i.test(header)) {
        // A section divider: the content mode is set by the title line that
        // follows it, so anything trailing the previous section stops here.
        mode = 'skip';
        sawTableHeader = false;
        continue;
      }
      const titleMode = sectionModeOf(header);
      if (titleMode) {
        mode = titleMode;
        sawTableHeader = false;
        continue;
      }
      if ((mode === 'roles' || mode === 'achievements') && header.includes('|')) {
        block = { header, body: [] };
        continue;
      }
      if (mode === 'education' && /languages|citizenship/i.test(header)) {
        sawTableHeader = true;
        continue;
      }
      mode = 'skip';
      continue;
    }
    if (!raw) continue;
    if (mode === 'roles' || mode === 'achievements') {
      if (block) block.body.push(raw);
      continue;
    }
    if (mode === 'projects' || mode === 'capabilities' || mode === 'education') {
      if (raw.includes('|')) {
        const cells = raw.split('|').map((c) => c.trim());
        if (isLabelRow(cells)) {
          sawTableHeader = true;
          continue;
        }
        const item = tableRowItem(mode, cells);
        if (item) {
          sawTableHeader = true;
          out.push(item);
        }
      } else if (mode === 'education' && sawTableHeader) {
        const item = factItem(raw);
        if (item) out.push(item);
      }
    }
  }
  flushBlock();
  return out;
}

/**
 * The fallback for text with no Career Master sections (a paste, another
 * document): a conservative line read. A markdown header, a table-label row
 * and anything short are skipped, and the evidence level is always `gap` —
 * no proximity guess. Far stricter than reading every line over 20 chars.
 */
function parseFreeform(lines: readonly string[]): DraftItem[] {
  const out: DraftItem[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (!raw || headerText(raw) !== null) continue;
    const bulleted = BULLET.exec(raw)?.[1]?.trim();
    const line = bulleted ?? raw;
    if (raw.includes('|')) {
      const cells = raw.split('|').map((c) => c.trim());
      if (isLabelRow(cells)) continue;
    }
    const dateMatch = DATE_RANGE.exec(raw) ?? DATE_RANGE.exec(lines[i + 1] ?? '');
    const roleMatch = ROLE_LINE.exec(raw);
    if (!bulleted && !(roleMatch && dateMatch) && !HAS_METRIC.test(line) && line.length < MIN_FREEFORM) continue;
    const kind: ItemKind = roleMatch && dateMatch ? 'role' : HAS_METRIC.test(line) ? 'metric' : 'achievement';
    out.push({
      kind,
      text: clip(line),
      evidenceLevel: 'gap',
      employer: roleMatch && dateMatch ? roleMatch[1]!.trim() : null,
      role: roleMatch && dateMatch ? roleMatch[2]!.trim() : null,
      startDate: dateMatch?.[1] ?? null,
      endDate: dateMatch?.[2] ?? null,
      context: null,
      metrics: metricsIn(line),
      skills: [],
      sourceQuote: clip(raw),
    });
  }
  return out;
}

/**
 * The source text → structured career items. Deterministic — no AI, no
 * inference beyond the document's own structure and labels. Every item lands
 * `gap` unless its own block names a stronger level; none is ever marked
 * reviewed. The person confirms or rejects each one.
 */
export function draftItemsFromText(sourceText: string): DraftItem[] {
  const lines = sourceText.split(/\r?\n/).map((l) => l.trim());
  const structured = lines.some((l) => {
    const h = headerText(l);
    return h !== null && (/^section\b/i.test(h) || sectionModeOf(h) !== null);
  });
  const items = structured ? parseStructured(lines) : parseFreeform(lines);
  return dedupeItems(items).slice(0, MAX_ITEMS_PER_SOURCE);
}

/** A term the item names: its skills, or a whole word inside its own text. */
export function itemNames(item: { skills: readonly string[]; text: string }, term: string): boolean {
  const lower = term.toLowerCase();
  return item.skills.some((s) => s.toLowerCase() === lower) || titleHasKeyword(item.text.toLowerCase(), term);
}

export interface CareerLine {
  term: string;
  itemId: number;
  evidenceLevel: EvidenceLevel;
  text: string;
}

/**
 * The gap terms a reviewed, achieved-result item can back, each line naming
 * which item and at what evidence level — the traceability the spec asks
 * for. An item that is not `usableAsResumeFact` (a target, a proposal, a
 * gap, or anything not yet confirmed) backs nothing here, however well it
 * matches the term.
 */
export function careerLines(terms: readonly string[], items: readonly (CareerItemFields & { id: number; status: ItemStatus })[]): CareerLine[] {
  const usable = items.filter(usableAsResumeFact);
  const out: CareerLine[] = [];
  for (const term of terms) {
    const hit = usable.find((item) => itemNames(item, term));
    if (hit) out.push({ term, itemId: hit.id, evidenceLevel: hit.evidenceLevel, text: hit.text });
  }
  return out;
}

const EVIDENCE_RANK: Record<EvidenceLevel, number> = { verified: 0, user_confirmed: 1, target_kpi: 2, strategy_proposal: 3, gap: 4 };
export const KIND_RANK: Record<ItemKind, number> = { role: 0, achievement: 1, project: 2, expertise: 3, skill: 4, metric: 5, context: 6, other: 7 };

/** Draft items first (they need a decision), then by kind, then the strongest evidence. */
export function compareItems(a: { status: ItemStatus; kind: ItemKind; evidenceLevel: EvidenceLevel }, b: { status: ItemStatus; kind: ItemKind; evidenceLevel: EvidenceLevel }): number {
  const pending = Number(a.status !== 'draft') - Number(b.status !== 'draft');
  if (pending !== 0) return pending;
  return KIND_RANK[a.kind] - KIND_RANK[b.kind] || EVIDENCE_RANK[a.evidenceLevel] - EVIDENCE_RANK[b.evidenceLevel];
}

/** The review page's filters: a status, a kind, and a free-text match over the item's own words. */
export interface CareerItemFilter {
  status: ItemStatus | 'all';
  kind: ItemKind | 'all';
  q: string;
}

export function emptyCareerFilter(): CareerItemFilter {
  return { status: 'all', kind: 'all', q: '' };
}

/** A filter is in force when any part narrows the list. */
export function careerFilterActive(f: CareerItemFilter): boolean {
  return f.status !== 'all' || f.kind !== 'all' || f.q.trim() !== '';
}

interface FilterableItem {
  status: ItemStatus;
  kind: ItemKind;
  text: string;
  employer: string | null;
  role: string | null;
  context: string | null;
  skills: readonly string[];
}

/** The items a filter keeps: status and kind are exact, `q` matches any of the item's own text fields. */
export function filterCareerItems<T extends FilterableItem>(items: readonly T[], filter: CareerItemFilter): T[] {
  const q = filter.q.trim().toLowerCase();
  return items.filter((item) => {
    if (filter.status !== 'all' && item.status !== filter.status) return false;
    if (filter.kind !== 'all' && item.kind !== filter.kind) return false;
    if (!q) return true;
    const hay = [item.text, item.employer, item.role, item.context, ...item.skills].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q);
  });
}
