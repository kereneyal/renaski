import { isAchievedResult, itemNames, usableAsResumeFact, type CareerItemFields, type EvidenceLevel, type ItemKind, type ItemStatus } from '../career/model';
import { clipText, storableText } from '../text-utils';
import type { Gap } from './model';

/*
 * The evidence-backed tailoring draft (ADR 1040). Pure. The person stands in
 * front of the gaps a stored comparison found and the Career Master items that
 * back them, ticks the ones to include, and may adjust each phrasing; this
 * module turns that choice into a draft, each line naming the Career Master
 * item and evidence level behind it.
 *
 * The gate is `usableAsResumeFact`, applied here a second time at assembly —
 * not only in the UI that offered the candidates. A target, a KPI, a strategy,
 * a proposal, a gap, or any item the person has not confirmed can never reach
 * a draft line, however the form was filled or forged: it is dropped with a
 * reason instead. Nothing here writes, sends, or rewords beyond the person's
 * own edit; the draft is read, copied, or downloaded by an explicit action,
 * and it never replaces a resume.
 */

/** A Career Master item as the assembler needs it: its fields, its id, and the status the gate reads. */
export type UsableItem = CareerItemFields & { id: number; status: ItemStatus };

/** One Career Master item offered against one gap term — a line the person may tick and whose wording they may adjust. */
export interface DraftCandidate {
  term: string;
  requirement: Gap['requirement'];
  primary: boolean;
  itemId: number;
  kind: ItemKind;
  evidenceLevel: EvidenceLevel;
  /** The item's own words, offered as the starting phrasing. */
  suggested: string;
}

/** The source behind a draft line: which Career Master item, at what evidence level — the traceability the spec asks for. */
export interface LineSource {
  itemId: number;
  evidenceLevel: EvidenceLevel;
}

export interface DraftLine {
  kind: 'skills' | 'bullet';
  /** A skills line's terms joined, or the person's approved phrasing of one item. */
  text: string;
  /** The gap terms this line answers. */
  terms: string[];
  sources: LineSource[];
}

export type DropReason = 'not_found' | 'not_usable' | 'empty';

export interface Dropped {
  itemId: number;
  reason: DropReason;
}

export interface AssembledDraft {
  lines: DraftLine[];
  /** Selected items that could not become a line, and why — shown to the person, never silent. */
  dropped: Dropped[];
}

export interface DraftSelection {
  itemId: number;
  /** The person's phrasing for this item: their edit of the item's own words. */
  text: string;
}

/** At most this many items offered per gap term, strongest evidence first. */
const MAX_PER_TERM = 5;
/** A single resume line; the person's edited phrasing is clamped to it. */
const MAX_LINE = 600;

const EVIDENCE_RANK: Record<EvidenceLevel, number> = { verified: 0, user_confirmed: 1, target_kpi: 2, strategy_proposal: 3, gap: 4 };

/**
 * For each gap, the confirmed achieved-result Career Master items that name
 * the term — the only items ever offered. A target, a KPI, a proposal, a gap,
 * or anything not confirmed is never a candidate (`usableAsResumeFact`).
 */
export function draftCandidates(gaps: readonly Gap[], items: readonly UsableItem[]): DraftCandidate[] {
  const usable = items.filter(usableAsResumeFact);
  const out: DraftCandidate[] = [];
  for (const gap of gaps) {
    const naming = usable
      .filter((item) => itemNames(item, gap.term))
      .sort((a, b) => EVIDENCE_RANK[a.evidenceLevel] - EVIDENCE_RANK[b.evidenceLevel] || a.id - b.id)
      .slice(0, MAX_PER_TERM);
    for (const item of naming) {
      out.push({ term: gap.term, requirement: gap.requirement, primary: gap.primary, itemId: item.id, kind: item.kind, evidenceLevel: item.evidenceLevel, suggested: item.text });
    }
  }
  return out;
}

/** One Career Master item offered in the builder, with every gap term it covers — candidates grouped by item. */
export interface ItemOffer {
  itemId: number;
  kind: ItemKind;
  evidenceLevel: EvidenceLevel;
  suggested: string;
  terms: string[];
}

/** Candidates grouped by item: an item naming several gap terms is offered once, listing them all. */
export function groupCandidates(candidates: readonly DraftCandidate[]): ItemOffer[] {
  const byId = new Map<number, ItemOffer>();
  for (const c of candidates) {
    const cur = byId.get(c.itemId);
    if (cur) {
      if (!cur.terms.includes(c.term)) cur.terms.push(c.term);
    } else {
      byId.set(c.itemId, { itemId: c.itemId, kind: c.kind, evidenceLevel: c.evidenceLevel, suggested: c.suggested, terms: [c.term] });
    }
  }
  return [...byId.values()];
}

/** The gap terms with at least one usable Career Master item behind them — the skills a skills line may carry. */
export function backedTerms(gaps: readonly Gap[], items: readonly UsableItem[]): string[] {
  const usable = items.filter(usableAsResumeFact);
  return gaps.map((g) => g.term).filter((term) => usable.some((item) => itemNames(item, term)));
}

/** One resume line of edited phrasing: a single line, no control characters, clamped. */
function cleanLine(text: string): string {
  return clipText(storableText(text).replace(/\s+/g, ' ').trim(), MAX_LINE);
}

/**
 * Turn the person's selection into a draft. Every selected item is re-read
 * from the authoritative list and run through `usableAsResumeFact` again: a
 * forged or stale id, an item the person has not confirmed, or one whose
 * evidence level is a target/KPI/strategy/proposal/gap is dropped with a
 * reason, never rendered as fact. Bullets keep the selection's order; the
 * skills line, if any, comes first.
 */
export function assembleDraft(input: {
  selections: readonly DraftSelection[];
  skillTerms: readonly string[];
  gapTerms: readonly string[];
  items: readonly UsableItem[];
}): AssembledDraft {
  const byId = new Map(input.items.map((i) => [i.id, i]));
  const gapSet = new Set(input.gapTerms);
  const lines: DraftLine[] = [];
  const dropped: Dropped[] = [];

  // The skills line: gap terms the person ticked that a usable item actually backs.
  const skillTerms = [...new Set(input.skillTerms)].filter((term) => gapSet.has(term));
  const skillBacking = skillTerms
    .map((term) => ({ term, item: input.items.find((i) => usableAsResumeFact(i) && itemNames(i, term)) }))
    .filter((b): b is { term: string; item: UsableItem } => b.item != null);
  if (skillBacking.length > 0) {
    const sources: LineSource[] = [];
    const seen = new Set<number>();
    for (const { item } of skillBacking) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      sources.push({ itemId: item.id, evidenceLevel: item.evidenceLevel });
    }
    lines.push({ kind: 'skills', text: skillBacking.map((b) => b.term).join(', '), terms: skillBacking.map((b) => b.term), sources });
  }

  // A bullet per selected item, in the order the person listed them; one item answering several gaps is one bullet.
  const seenItems = new Set<number>();
  for (const selection of input.selections) {
    if (seenItems.has(selection.itemId)) continue;
    seenItems.add(selection.itemId);
    const item = byId.get(selection.itemId);
    if (!item) {
      dropped.push({ itemId: selection.itemId, reason: 'not_found' });
      continue;
    }
    if (!usableAsResumeFact(item)) {
      dropped.push({ itemId: selection.itemId, reason: 'not_usable' });
      continue;
    }
    const text = cleanLine(selection.text);
    if (text.length === 0) {
      dropped.push({ itemId: selection.itemId, reason: 'empty' });
      continue;
    }
    const terms = input.gapTerms.filter((term) => itemNames(item, term));
    lines.push({ kind: 'bullet', text, terms, sources: [{ itemId: item.id, evidenceLevel: item.evidenceLevel }] });
  }

  return { lines, dropped };
}

/** The draft's lines as plain text to copy — the resume's own words, without the source notes, which are for the person. */
export function draftText(draft: AssembledDraft): string {
  return draft.lines.map((l) => (l.kind === 'skills' ? l.text : `• ${l.text}`)).join('\n');
}

/**
 * The draft as a Markdown file to download — an explicit export. Each line
 * carries its source items and evidence levels as a comment, so the
 * traceability travels with the file. Resume content, so it is not translated.
 */
export function draftMarkdown(draft: AssembledDraft, job: { title: string; company: string }): string {
  const sourceNote = (sources: readonly LineSource[]): string => sources.map((s) => `#${s.itemId} (${s.evidenceLevel})`).join(', ');
  const out: string[] = [
    `# Tailoring draft — ${job.title} at ${job.company}`,
    '',
    'Evidence-backed draft from your Career Master. Not a resume: nothing here has been sent, submitted, or saved over a resume.',
    '',
  ];
  const skills = draft.lines.find((l) => l.kind === 'skills');
  const bullets = draft.lines.filter((l) => l.kind === 'bullet');
  if (skills) {
    out.push('## Skills', skills.text, `<!-- sources: ${sourceNote(skills.sources)} -->`, '');
  }
  if (bullets.length > 0) {
    out.push('## Experience');
    for (const line of bullets) {
      out.push(`- ${line.text}`, `  <!-- answers: ${line.terms.join(', ') || '—'} · source: ${sourceNote(line.sources)} -->`);
    }
    out.push('');
  }
  return out.join('\n');
}

/** Asserted for anyone reading a draft: every line's sources are achieved results. Used by the page's guard and the tests. */
export function everySourceAchieved(draft: AssembledDraft): boolean {
  return draft.lines.every((l) => l.sources.every((s) => isAchievedResult(s.evidenceLevel)));
}
