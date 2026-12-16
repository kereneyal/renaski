import { z } from 'zod';

/*
 * The notarization authorization (ADR 1064, P3-M1b2a). Pure. Sending a signed
 * disk image to Apple's notary service is a transfer of the whole application to
 * a third party, so it happens only on the owner's explicit, written word, and
 * that word is narrow: it names the exact image (SHA-256), the exact source
 * commit, the signing Team ID, the one destination, the approver and the moment
 * of approval, it expires, and it is good for ONE submission. Nothing is
 * authorized by implication, by a pattern or by a default; a document that is
 * missing, malformed, wider than this, stale, already used or about another image
 * is refused, and the refusal says why.
 *
 * A document says what it is for (`purpose`): the owner's word for a release, or
 * a synthetic fixture a rehearsal or a test made. The two never cross: a release
 * refuses a synthetic document, and anything that only looks like one (a
 * placeholder Team ID, a fixture's name as the approver, a nonce no generator
 * would produce), and a rehearsal refuses the owner's document so a rehearsal can
 * never spend it. The approver must be one of the people the release names.
 * B2a defines and tests the contract only: no submission is made, with or
 * without a valid-looking authorization.
 */

export const AUTHORIZATION_FORMAT = 'renaski-notarization-authorization/2';
const NOTARY_SERVICE = 'apple-notary-service';
/** The longest an authorization may live, in days: it is for this release, not for next month's. */
export const MAX_AUTHORIZATION_DAYS = 7;
/** How far ahead of this machine's clock an approval time may be and still count as now. */
const CLOCK_SKEW_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

const Instant = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, 'a UTC time, YYYY-MM-DDTHH:MM:SSZ');

const Schema = z
  .object({
    format: z.literal(AUTHORIZATION_FORMAT),
    purpose: z.enum(['release', 'synthetic-test']),
    dmgSha256: z.string().regex(/^[0-9a-f]{64}$/, 'a full SHA-256 in lower case, no wildcard'),
    commit: z.string().regex(/^[0-9a-f]{40}$/, 'a full 40-character commit, no abbreviation or wildcard'),
    teamId: z.string().regex(/^[A-Z0-9]{10}$/, 'a ten-character Team ID'),
    service: z.literal(NOTARY_SERVICE),
    approvedBy: z.string().min(2).max(120).refine((s) => !/[*?]/.test(s) && !/^(anyone|everyone|all|any)$/i.test(s.trim()), 'a named person, not a pattern'),
    approvedAt: Instant,
    expiresAt: Instant,
    nonce: z.string().regex(/^[0-9a-f]{32}$/, '32 hex characters, unique to this authorization'),
    submissions: z.literal(1),
  })
  .strict();

export type NotarizationAuthorization = z.infer<typeof Schema>;

export interface AuthorizationContext {
  /** What kind of run would use it: a release takes only the owner's word, a rehearsal only a synthetic fixture. */
  run: 'release' | 'synthetic';
  /** The image about to be submitted, as it is on disk now. */
  dmgSha256: string;
  /** The commit this run builds. */
  commit: string;
  /** The Team ID the package is signed with. */
  teamId: string;
  /** Now, as an ISO time. */
  now: string;
  /** Nonces of authorizations already spent. */
  used: ReadonlySet<string>;
  /** The people who may approve a submission (a release names them; none named means nobody can). */
  approvers: ReadonlySet<string>;
}

/** Team IDs that are placeholders or fixtures, never a real team. */
const PLACEHOLDER_TEAMS = /^(X{10}|0{10}|A{10}|TEAMID\d{4}|TESTTEAM\d{2}|SYNTHETIC\d)$/;
/** Words that name a fixture, a rehearsal or a stand-in rather than a person. */
const SYNTHETIC_WORDS = /\b(synthetic|simulat\w*|dry[ -]?run|fixture|placeholder|test(ing)?|example|dummy|fake|rehears\w*|no owner|lorem)\b/i;

/** Whether a piece of text names a fixture, a simulation or a rehearsal instead of a person or a real review. */
export function namesAFixture(text: string): boolean {
  return SYNTHETIC_WORDS.test(text);
}

/** The marks of a fixture a document carries, whatever its purpose says. */
export function syntheticMarks(a: Pick<NotarizationAuthorization, 'teamId' | 'approvedBy' | 'nonce' | 'commit' | 'dmgSha256'>): string[] {
  const marks: string[] = [];
  if (PLACEHOLDER_TEAMS.test(a.teamId)) marks.push('a placeholder Team ID');
  if (namesAFixture(a.approvedBy)) marks.push('an approver that names a fixture or a rehearsal');
  if (new Set(a.nonce).size < 8) marks.push('a nonce no random generator would produce');
  if (/^(.)\1+$/.test(a.commit)) marks.push('a commit that is one repeated character');
  if (/^(.)\1+$/.test(a.dmgSha256)) marks.push('a digest that is one repeated character');
  return marks;
}

/** Everything wrong with an authorization for this moment. Empty only when it is complete, exact, current, unused and of the right kind. */
export function authorizationProblems(raw: unknown, ctx: AuthorizationContext): string[] {
  if (raw === undefined || raw === null) return ['there is no authorization: notarization is never done by implication'];
  const parsed = Schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return [`the authorization is malformed${issue ? ` (${issue.path.join('.') || 'document'}: ${issue.message})` : ''}`];
  }
  const a = parsed.data;
  const problems: string[] = [];
  if (ctx.run === 'release') {
    if (a.purpose !== 'release') problems.push("a synthetic authorization is never the owner's approval of a release");
    const marks = syntheticMarks(a);
    if (marks.length > 0) problems.push(`the authorization looks synthetic (${marks.join('; ')}): a release takes only the owner's real approval`);
    if (!ctx.approvers.has(a.approvedBy)) problems.push('the authorization is not signed off by a person this release names as an approver');
  } else if (a.purpose !== 'synthetic-test') {
    problems.push("the owner's release authorization is never used by a rehearsal: it would be spent for nothing");
  }
  if (a.dmgSha256 !== ctx.dmgSha256) problems.push('the authorization is for a different disk image than the one to be submitted');
  if (a.commit !== ctx.commit) problems.push('the authorization is for a different source commit');
  if (a.teamId !== ctx.teamId) problems.push('the authorization names a different signing Team ID');
  const approved = Date.parse(a.approvedAt);
  const expires = Date.parse(a.expiresAt);
  const now = Date.parse(ctx.now);
  if (Number.isNaN(approved) || Number.isNaN(expires) || Number.isNaN(now)) problems.push('the authorization has an impossible time');
  else {
    if (approved > now + CLOCK_SKEW_MS) problems.push('the authorization is dated in the future');
    if (expires <= now) problems.push('the authorization has expired');
    if (expires <= approved) problems.push('the authorization expires before it was approved');
    if (expires - approved > MAX_AUTHORIZATION_DAYS * DAY_MS) problems.push(`the authorization lasts longer than ${MAX_AUTHORIZATION_DAYS} days`);
  }
  if (ctx.used.has(a.nonce)) problems.push('this authorization was already used: it is good for one submission');
  return problems;
}

/** The authorization as the owner writes it: a template with every field named and none filled in by a default. Printed for a person to complete; nothing here approves anything. */
export const AUTHORIZATION_TEMPLATE: Readonly<Record<keyof NotarizationAuthorization, string | number>> = {
  format: AUTHORIZATION_FORMAT,
  purpose: 'release',
  dmgSha256: '<the 64-character SHA-256 of the signed disk image>',
  commit: '<the full 40-character commit that was built>',
  teamId: '<the ten-character Team ID that signed it>',
  service: NOTARY_SERVICE,
  approvedBy: '<your name, as the release names its approvers>',
  approvedAt: '<YYYY-MM-DDTHH:MM:SSZ, now, in UTC>',
  expiresAt: '<YYYY-MM-DDTHH:MM:SSZ, at most 7 days later>',
  nonce: '<32 random hex characters, new for this authorization>',
  submissions: 1,
};

/** The one place an authorization is read for use: it takes the owner's file text and refuses anything that is not that document. */
export function parseAuthorization(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
