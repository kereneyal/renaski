/*
 * Deterministic job-title normalization, whole-word phrase and wildcard matching,
 * and deterministic English title-variation suggestions for Job Discovery.
 *
 * Pure — no DB, no HTTP, no AI calls.
 */

export interface TitleFilter {
  includedTitles: readonly string[];
  excludedTerms: readonly string[];
}

export interface TitleMatchResult {
  accepted: boolean;
  matchedInclude: string | null;
  matchedExclude: string | null;
}

/**
 * Normalize a job title or filter phrase for matching:
 * - NFKC normalization and lowercasing
 * - Fold "R&D" / "R & D" to "rd"
 * - Replace punctuation (except `*` when preserveWildcard is true) with spaces
 * - Collapse whitespace
 * - Preserve Unicode letters and digits (\p{L}, \p{N}, including Hebrew)
 */
export function normalizeTitleText(text: string, preserveWildcard = false): string {
  const folded = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?<![\p{L}\p{N}])r\s*&\s*d(?![\p{L}\p{N}])/gu, 'rd');

  const cleaned = preserveWildcard
    ? folded.replace(/[^\p{L}\p{N}*]+/gu, ' ')
    : folded.replace(/[^\p{L}\p{N}]+/gu, ' ');

  return cleaned.replace(/\s+/g, ' ').trim();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compile a title phrase into a whole-word Unicode RegExp.
 * A `*` token matches 0 to 3 intervening words (`(?:\S+\s+){0,3}`), e.g.,
 * `"director * product"` matches `"Director of Product"`, `"Director, Product Management"`,
 * and `"Director of Global Product"`.
 */
export function compileTitlePattern(phrase: string): RegExp | null {
  const normalized = normalizeTitleText(phrase, true);
  if (normalized.length === 0) return null;

  const rawTokens = normalized.split(' ').filter((t) => t.length > 0);
  if (rawTokens.length === 0 || rawTokens.every((t) => t === '*')) return null;

  // Collapse adjacent '*' tokens so "* *" doesn't blow up backtracking
  const tokens: string[] = [];
  for (const tok of rawTokens) {
    if (tok === '*' && tokens[tokens.length - 1] === '*') continue;
    tokens.push(tok);
  }

  let pattern = '';
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok === '*') {
      if (i === 0) {
        pattern += '(?:\\S+\\s+){0,3}';
      } else if (i === tokens.length - 1) {
        pattern += '(?:\\s+\\S+){0,3}';
      } else {
        pattern += '\\s+(?:\\S+\\s+){0,3}';
      }
    } else {
      const prev = i > 0 ? tokens[i - 1] : null;
      if (i > 0 && prev !== '*') {
        pattern += '\\s+';
      }
      pattern += escapeRegExp(tok);
    }
  }

  return new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'u');
}

/**
 * Match a raw job title against included title phrases and excluded terms.
 *
 * Rules:
 * - An empty `includedTitles` list rejects (`accepted: false`).
 * - Any matching `excludedTerms` phrase rejects even if an include phrase also matched.
 * - Returns the first matched include and first matched exclude for provenance/explainability.
 */
export function matchTitle(title: string, filter: TitleFilter): TitleMatchResult {
  const normalizedTitle = normalizeTitleText(title, false);
  if (normalizedTitle.length === 0 || filter.includedTitles.length === 0) {
    return { accepted: false, matchedInclude: null, matchedExclude: null };
  }

  let matchedExclude: string | null = null;
  for (const rawExclude of filter.excludedTerms) {
    const trimmed = rawExclude.trim();
    if (!trimmed) continue;
    const regex = compileTitlePattern(trimmed);
    if (regex && regex.test(normalizedTitle)) {
      matchedExclude = trimmed;
      break;
    }
  }

  let matchedInclude: string | null = null;
  for (const rawInclude of filter.includedTitles) {
    const trimmed = rawInclude.trim();
    if (!trimmed) continue;
    const regex = compileTitlePattern(trimmed);
    if (regex && regex.test(normalizedTitle)) {
      matchedInclude = trimmed;
      break;
    }
  }

  if (matchedExclude !== null) {
    return { accepted: false, matchedInclude, matchedExclude };
  }

  if (matchedInclude === null) {
    return { accepted: false, matchedInclude: null, matchedExclude: null };
  }

  return { accepted: true, matchedInclude, matchedExclude: null };
}

interface RoleFamilyCatalog {
  triggers: readonly string[];
  included: readonly string[];
  excluded: readonly string[];
}

const ROLE_CATALOG: readonly RoleFamilyCatalog[] = [
  {
    triggers: [
      'vp product',
      'vp of product',
      'head of product',
      'director of product',
      'product director',
      'chief product officer',
      'cpo',
      'group product manager',
      'product leadership',
      'product leader',
      'product lead',
      'principal product manager',
    ],
    included: [
      'VP Product',
      'VP of Product',
      'Head of Product',
      'Director of Product',
      'Product Director',
      'Director * Product',
      'Group Product Manager',
      'Principal Product Manager',
      'Product Lead',
      'Lead Product Manager',
      'Chief Product Officer',
    ],
    excluded: ['Product Marketing', 'Product Designer', 'Project Manager', 'Intern', 'Junior', 'Associate'],
  },
  {
    triggers: ['product manager', 'product management', 'pm', 'senior product manager', 'technical product manager'],
    included: [
      'Product Manager',
      'Senior Product Manager',
      'Staff Product Manager',
      'Principal Product Manager',
      'Lead Product Manager',
      'Group Product Manager',
      'Product Lead',
      'Technical Product Manager',
      'Director of Product',
      'Head of Product',
    ],
    excluded: ['Product Marketing', 'Product Designer', 'Project Manager', 'Intern'],
  },
  {
    triggers: [
      'vp engineering',
      'vp of engineering',
      'vp r&d',
      'vp rd',
      'head of engineering',
      'director of engineering',
      'engineering director',
      'cto',
      'chief technology officer',
    ],
    included: [
      'VP Engineering',
      'VP of Engineering',
      'VP R&D',
      'Head of Engineering',
      'Head of R&D',
      'Director of Engineering',
      'Engineering Director',
      'Director * Engineering',
      'CTO',
    ],
    excluded: ['Intern', 'Junior', 'Support', 'Sales'],
  },
  {
    triggers: ['engineering manager', 'software engineering manager', 'team lead', 'r&d team lead', 'tech lead'],
    included: [
      'Engineering Manager',
      'Software Engineering Manager',
      'Senior Engineering Manager',
      'R&D Team Lead',
      'Software Team Lead',
      'Tech Lead',
      'Director of Engineering',
    ],
    excluded: ['Intern', 'Junior', 'Support', 'QA'],
  },
  {
    triggers: [
      'backend',
      'back end',
      'software engineer',
      'software developer',
      'full stack',
      'fullstack',
      'frontend',
      'front end',
    ],
    included: [
      'Software Engineer',
      'Senior Software Engineer',
      'Staff Software Engineer',
      'Principal Software Engineer',
      'Backend Engineer',
      'Senior Backend Engineer',
      'Full Stack Engineer',
      'Fullstack Developer',
      'Software Developer',
    ],
    excluded: ['Intern', 'Student', 'QA', 'Manual'],
  },
  {
    triggers: ['data scientist', 'machine learning', 'ai engineer', 'ml engineer', 'applied scientist', 'research scientist'],
    included: [
      'Machine Learning Engineer',
      'Senior Machine Learning Engineer',
      'AI Engineer',
      'Data Scientist',
      'Senior Data Scientist',
      'Applied Scientist',
      'ML Research Engineer',
    ],
    excluded: ['Intern', 'Data Entry', 'Annotator'],
  },
  {
    triggers: ['data engineer', 'analytics engineer', 'bi developer', 'data platform'],
    included: [
      'Data Engineer',
      'Senior Data Engineer',
      'Lead Data Engineer',
      'Analytics Engineer',
      'Data Platform Engineer',
    ],
    excluded: ['Intern', 'Data Entry'],
  },
  {
    triggers: ['devops', 'sre', 'site reliability', 'platform engineer', 'cloud engineer', 'infrastructure engineer'],
    included: [
      'DevOps Engineer',
      'Senior DevOps Engineer',
      'Site Reliability Engineer',
      'Platform Engineer',
      'Cloud Infrastructure Engineer',
    ],
    excluded: ['Intern', 'Helpdesk', 'IT Support'],
  },
  {
    triggers: ['security engineer', 'application security', 'appsec', 'cybersecurity', 'cloud security', 'security researcher'],
    included: [
      'Security Engineer',
      'Senior Security Engineer',
      'Application Security Engineer',
      'Cloud Security Engineer',
      'Security Researcher',
      'Product Security Engineer',
    ],
    excluded: ['Intern', 'Physical Security', 'Guard'],
  },
  {
    triggers: ['product designer', 'ux designer', 'ui/ux', 'head of design', 'design lead'],
    included: [
      'Product Designer',
      'Senior Product Designer',
      'Staff Product Designer',
      'Lead Product Designer',
      'UX Designer',
      'Head of Design',
    ],
    excluded: ['Intern', 'Graphic Designer', 'Motion'],
  },
  {
    triggers: ['qa', 'quality assurance', 'automation engineer', 'sdet', 'test engineer'],
    included: [
      'QA Automation Engineer',
      'Senior QA Engineer',
      'SDET',
      'Test Automation Engineer',
      'QA Lead',
    ],
    excluded: ['Intern'],
  },
];

export interface DeterministicSuggestions {
  included: string[];
  excluded: string[];
}

/**
 * Deterministic title variation generator: maps a seed role and optional
 * Career Master roles into realistic English job-title variations and exclusions.
 */
export function suggestTitleVariationsDeterministic(
  seedRole: string,
  careerRoles: readonly string[] = [],
): DeterministicSuggestions {
  const inputs = [seedRole, ...careerRoles].map((r) => r.trim()).filter((r) => r.length > 0);
  const included: string[] = [];
  const excluded: string[] = [];
  const seenInc = new Set<string>();
  const seenExc = new Set<string>();

  const pushInc = (val: string) => {
    const clean = val.trim();
    const key = normalizeTitleText(clean, true);
    if (clean.length > 0 && key.length > 0 && !seenInc.has(key)) {
      seenInc.add(key);
      included.push(clean);
    }
  };

  const pushExc = (val: string) => {
    const clean = val.trim();
    const key = normalizeTitleText(clean, true);
    if (clean.length > 0 && key.length > 0 && !seenExc.has(key)) {
      seenExc.add(key);
      excluded.push(clean);
    }
  };

  for (const input of inputs) {
    pushInc(input);
    const norm = normalizeTitleText(input, false);
    for (const family of ROLE_CATALOG) {
      const hit = family.triggers.some((trig) => {
        const pat = compileTitlePattern(trig);
        return pat ? pat.test(norm) : norm.includes(trig);
      });
      if (hit) {
        for (const inc of family.included) pushInc(inc);
        for (const exc of family.excluded) {
          // Do not exclude a term that appears in the user's own seed role
          const excPat = compileTitlePattern(exc);
          if (!excPat || !excPat.test(norm)) pushExc(exc);
        }
      }
    }
  }

  // Generic variations if no catalog family matched the seed role
  if (included.length <= 1 && seedRole.trim().length > 0) {
    const base = seedRole
      .trim()
      .replace(/^(?:senior|sr\.?|lead|principal|staff|head of|director of|vp of|vp|junior|jr\.?)\s+/i, '')
      .trim();
    if (base.length > 1) {
      pushInc(base);
      pushInc(`Senior ${base}`);
      pushInc(`Lead ${base}`);
      pushInc(`Principal ${base}`);
      pushInc(`Head of ${base}`);
      pushInc(`Director of ${base}`);
    }
    pushExc('Intern');
  }

  return { included: included.slice(0, 14), excluded: excluded.slice(0, 10) };
}
