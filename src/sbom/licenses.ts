/*
 * Licence policy for what ships in the desktop package (ADR 1064, P3-0). Pure.
 *
 * A component's licence is an SPDX expression. `evaluateLicense` says what the
 * expression allows us to do, never "probably fine":
 *
 *   allowed   permissive, redistributable with its notice
 *   review    redistributable on conditions a person must have read (a weak
 *             copyleft library that may only be linked dynamically, attribution
 *             terms, a licence that is not on the SPDX list): never silently passed
 *   denied    strong copyleft or no grant at all
 *   unknown   no usable statement of a licence (blank, "SEE LICENSE", "MIT*")
 *
 * OR picks the best alternative we may use (and says which); AND needs every
 * term, so the worst one decides.
 */

export type LicenseStatus = 'allowed' | 'review' | 'denied' | 'unknown';

const ALLOWED = new Set([
  '0BSD', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'BlueOak-1.0.0', 'CC0-1.0', 'ISC', 'MIT', 'MIT-0',
  'OFL-1.1', 'PostgreSQL', 'Python-2.0', 'Unicode-3.0', 'Unicode-DFS-2016', 'Unlicense', 'Zlib', 'ICU', 'libpng-2.0',
]);

/** Redistributable, but on conditions that need a person to have read them for this product. */
const REVIEW = new Set([
  'LGPL-2.0-only', 'LGPL-2.0-or-later', 'LGPL-2.1-only', 'LGPL-2.1-or-later', 'LGPL-3.0-only', 'LGPL-3.0-or-later',
  'MPL-2.0', 'EPL-2.0', 'CC-BY-4.0', 'CC-BY-3.0', 'BSD-4-Clause', 'krb5', 'LicenseRef-NOTICE',
  // The application icon: no licence, a right of use the owner declared (renaski-mark.source.md); the icon-rights attestation is its review.
  'LicenseRef-Renaski-Owner-Declared',
]);

const DENIED_PREFIX = ['GPL-', 'AGPL-', 'SSPL-', 'CC-BY-NC', 'CC-BY-ND'];
const DENIED_EXACT = new Set(['UNLICENSED', 'Proprietary', 'LicenseRef-Proprietary']);

export type Expression = { kind: 'id'; id: string } | { kind: 'and' | 'or'; terms: Expression[] };

function tokens(text: string): string[] {
  return text.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').split(/\s+/).filter(Boolean);
}

/** A tiny SPDX expression parser: ids, WITH (kept as part of the id), AND, OR, parentheses. Throws on anything else. */
export function parseExpression(text: string): Expression {
  const toks = tokens(text);
  let i = 0;
  const atom = (): Expression => {
    const t = toks[i++];
    if (t === undefined) throw new Error('empty licence expression');
    if (t === '(') {
      const inner = or();
      if (toks[i++] !== ')') throw new Error('unclosed parenthesis in licence expression');
      return inner;
    }
    if (t === ')' || t === 'AND' || t === 'OR' || t === 'WITH') throw new Error(`unexpected ${t} in licence expression`);
    let id = t;
    if (toks[i] === 'WITH') {
      i += 1;
      id = `${t} WITH ${toks[i++] ?? ''}`;
    }
    return { kind: 'id', id };
  };
  const and = (): Expression => {
    const terms = [atom()];
    while (toks[i] === 'AND') {
      i += 1;
      terms.push(atom());
    }
    return terms.length === 1 ? terms[0]! : { kind: 'and', terms };
  };
  const or = (): Expression => {
    const terms = [and()];
    while (toks[i] === 'OR') {
      i += 1;
      terms.push(and());
    }
    return terms.length === 1 ? terms[0]! : { kind: 'or', terms };
  };
  const result = or();
  if (i !== toks.length) throw new Error('trailing text in licence expression');
  return result;
}

const RANK: Record<LicenseStatus, number> = { allowed: 0, review: 1, unknown: 2, denied: 3 };

function statusOfId(idRaw: string): LicenseStatus {
  const id = idRaw.replace(/\+$/, '-or-later');
  if (id.includes(' WITH ')) return 'review';
  if (ALLOWED.has(id)) return 'allowed';
  if (REVIEW.has(id)) return 'review';
  if (DENIED_EXACT.has(id) || DENIED_PREFIX.some((p) => id.startsWith(p))) return 'denied';
  return 'unknown';
}

export interface Evaluation {
  /** The expression as written (trimmed), or '' when there was none. */
  expression: string;
  status: LicenseStatus;
  /** The ids that apply once every OR is resolved to the best usable alternative. */
  applies: string[];
  /** Why the status is not "allowed". Empty when it is. */
  reason: string;
}

function evaluate(node: Expression): { status: LicenseStatus; applies: string[] } {
  if (node.kind === 'id') return { status: statusOfId(node.id), applies: [node.id] };
  const parts = node.terms.map(evaluate);
  if (node.kind === 'or') return parts.reduce((best, p) => (RANK[p.status] < RANK[best.status] ? p : best));
  const worst = parts.reduce<LicenseStatus>((w, p) => (RANK[p.status] > RANK[w] ? p.status : w), 'allowed');
  return { status: worst, applies: parts.flatMap((p) => p.applies) };
}

export function evaluateLicense(raw: string | null | undefined): Evaluation {
  const expression = (raw ?? '').trim();
  if (!expression) return { expression, status: 'unknown', applies: [], reason: 'no licence is declared' };
  if (/^SEE LICENSE|\*$/.test(expression) || /^(NONE|NOASSERTION)$/i.test(expression)) return { expression, status: 'unknown', applies: [], reason: 'the licence is not stated in a form that can be relied on' };
  let tree: Expression;
  try {
    tree = parseExpression(expression);
  } catch {
    return { expression, status: 'unknown', applies: [], reason: 'the licence expression cannot be read' };
  }
  const { status, applies } = evaluate(tree);
  const reason =
    status === 'allowed' ? '' : status === 'review' ? `needs a person's review: ${applies.filter((a) => statusOfId(a) === 'review').join(', ')}` : status === 'denied' ? `not redistributable here: ${applies.filter((a) => statusOfId(a) === 'denied').join(', ')}` : 'a licence id that is not on the policy list';
  return { expression, status, applies, reason };
}

/**
 * The SPDX id a licence file's own words state, for a package whose manifest
 * names none. Conservative: it names a licence only when the standard,
 * unmistakable sentences are there, and says nothing otherwise.
 */
export function detectLicenseText(text: string): string | null {
  const t = text.replace(/\s+/g, ' ');
  if (/Apache License,? Version 2\.0/i.test(t) && /TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/i.test(t)) return 'Apache-2.0';
  if (/Permission is hereby granted, free of charge, to any person obtaining a copy/i.test(t) && /THE SOFTWARE IS PROVIDED "AS IS"/i.test(t)) return 'MIT';
  if (/Permission to use, copy, modify, and\/or distribute this software for any purpose with or without fee is hereby granted/i.test(t)) return 'ISC';
  if (/Redistribution and use in source and binary forms, with or without modification, are permitted/i.test(t)) return /Neither the name of/i.test(t) ? 'BSD-3-Clause' : 'BSD-2-Clause';
  if (/This is free and unencumbered software released into the public domain/i.test(t)) return 'Unlicense';
  return null;
}
