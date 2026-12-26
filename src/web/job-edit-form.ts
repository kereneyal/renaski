import type { MessageKey } from '../i18n/catalog';
import { isRegionCode, resolveCountries } from '../countries';
import { linkKey } from '../duplicates/model';
import { titlesAgree } from '../fingerprint';
import { MAX_POSTING_CHARS } from '../jobs/manual-job';
import { EDIT_FIELDS, type EditField, type EditableJob } from '../jobs/manual-edits';
import type { WorkplaceCode } from '../location';
import { clipText, parseTagList, storableText, toStringArray } from '../text-utils';

/*
 * "Edit job details" (ADR 1076), the form's pure half: what the form posts,
 * read into the job's editable values or refused with the field that is
 * wrong, and the other stored jobs a corrected link or role would collide
 * with. Nothing here writes; the route does, after the person confirms a
 * collision.
 */

export const MAX_TITLE_CHARS = 300;
export const MAX_EMPLOYER_CHARS = 200;
export const MAX_LOCATION_CHARS = 300;
export const MAX_URL_CHARS = 2_000;
export const WORKPLACE_CHOICES: readonly WorkplaceCode[] = ['REMOTE', 'HYBRID', 'ONSITE', 'UNKNOWN'];

export type FormRefusal = { field: EditField; key: MessageKey; params?: Record<string, string | number> };

/** One line of text as a column takes it: no control characters, single spaces, cut at the limit. */
function line(value: unknown, max: number): string {
  return typeof value === 'string' ? clipText(storableText(value).replace(/\s+/g, ' ').trim(), max) : '';
}

/**
 * A posting link the dashboard may store: empty (a pasted posting can have
 * none), or an absolute http(s) address with a host and no credentials. A
 * `javascript:` or `data:` link is refused here and never rendered by
 * `safeHref` either.
 */
export function readPostingUrl(raw: string): { ok: true; url: string } | { ok: false } {
  const text = raw.trim();
  if (text === '') return { ok: true, url: '' };
  if (text.length > MAX_URL_CHARS) return { ok: false };
  try {
    const u = new URL(text);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.hostname === '' || u.username !== '' || u.password !== '') return { ok: false };
    return { ok: true, url: u.toString() };
  } catch {
    return { ok: false };
  }
}

type Body = Record<string, unknown>;

/**
 * The form as the job's values, or the first field it cannot take. The
 * description is required only when it was changed: a posting stored with a
 * short text stays editable in its other fields.
 */
export function readJobEditForm(body: Body, before: EditableJob): { ok: true; job: EditableJob } | { ok: false; refusal: FormRefusal } {
  const title = line(body.title, MAX_TITLE_CHARS);
  if (title === '') return { ok: false, refusal: { field: 'title', key: 'jobEdit.error.title' } };
  const employer = line(body.employer, MAX_EMPLOYER_CHARS);
  const location = line(body.location, MAX_LOCATION_CHARS);
  const workplace = WORKPLACE_CHOICES.find((w) => w === body.workplace);
  if (!workplace) return { ok: false, refusal: { field: 'workplace', key: 'jobEdit.error.workplace' } };
  const countries = resolveCountries(toStringArray(body.countries).flatMap(parseTagList));
  if (countries.unknown.length > 0) return { ok: false, refusal: { field: 'countries', key: 'jobEdit.error.country', params: { list: countries.unknown.join(', ') } } };
  const regions = [...new Set(toStringArray(body.regions).filter(isRegionCode))];
  const url = readPostingUrl(typeof body.url === 'string' ? body.url : '');
  if (!url.ok) return { ok: false, refusal: { field: 'url', key: 'jobEdit.error.url' } };
  const rawDescription = typeof body.description === 'string' ? storableText(body.description).replace(/\r\n?/g, '\n').trim() : before.description;
  const description = rawDescription === before.description.trim() ? before.description : rawDescription;
  if (description !== before.description) {
    if (description.length === 0) return { ok: false, refusal: { field: 'description', key: 'jobEdit.error.description' } };
    if (description.length > MAX_POSTING_CHARS) return { ok: false, refusal: { field: 'description', key: 'jobEdit.error.descriptionLong', params: { max: MAX_POSTING_CHARS } } };
  }
  return {
    ok: true,
    job: { title, employer: employer === '' ? null : employer, location, workplace, countries: countries.codes, regions, url: url.url, description },
  };
}

/** A field name the form posts, or null. */
export function editFieldOf(value: unknown): EditField | null {
  return EDIT_FIELDS.find((f) => f === value) ?? null;
}

export interface StoredJobRef {
  id: number;
  title: string;
  url: string;
  employerKey: string | null;
}

export interface Collision {
  id: number;
  title: string;
  /** `link`: the same posting address; `role`: the same role at the same company. */
  why: 'link' | 'role';
}

/**
 * Other stored jobs the corrected one would look like: the same address (as
 * two copies of a posting write it), or the same role at the same employer.
 * A hint for the person, never a merge: two jobs stay two jobs.
 */
export function findCollisions(job: StoredJobRef, others: readonly StoredJobRef[]): Collision[] {
  const key = job.url ? linkKey(job.url) : null;
  const out: Collision[] = [];
  for (const other of others) {
    if (other.id === job.id) continue;
    if (key !== null && other.url && linkKey(other.url) === key) out.push({ id: other.id, title: other.title, why: 'link' });
    else if (job.employerKey !== null && other.employerKey === job.employerKey && titlesAgree(job.title, other.title)) out.push({ id: other.id, title: other.title, why: 'role' });
  }
  return out;
}
