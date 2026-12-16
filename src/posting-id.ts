/*
 * The one thing that says two links lead to the same posting, whatever else
 * they carry. A LinkedIn alert puts a new `trackingId`, `midSig`, `eid` and
 * `otpToken` on the same job in every mail, and the same Greenhouse job is
 * linked from its board and from the company's own careers page. Pure.
 */

const LINKEDIN_JOB_RE = /^\/(?:comm\/)?jobs\/view\/(?:[^/]*-)?(\d{6,})\/?$/;
const GREENHOUSE_JOB_RE = /^\/[^/]+\/jobs\/(\d{6,})\/?$/;

function parsed(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function linkedInJob(url: URL): string | null {
  if (!/(^|\.)linkedin\.com$/.test(url.hostname.toLowerCase())) return null;
  return LINKEDIN_JOB_RE.exec(url.pathname)?.[1] ?? null;
}

/** `linkedin:<id>` or `greenhouse:<id>`, or null for a link that does not say which posting it is. */
export function canonicalPostingId(raw: string): string | null {
  const url = parsed(raw);
  if (!url) return null;
  const linkedIn = linkedInJob(url);
  if (linkedIn) return `linkedin:${linkedIn}`;
  const board = /(^|\.)greenhouse\.io$/.test(url.hostname.toLowerCase()) ? GREENHOUSE_JOB_RE.exec(url.pathname)?.[1] : undefined;
  const greenhouse = url.searchParams.get('gh_jid') ?? board ?? null;
  return greenhouse && /^\d{6,}$/.test(greenhouse) ? `greenhouse:${greenhouse}` : null;
}

/**
 * A LinkedIn job link with nothing of the mail it came in. Those parameters
 * are the recipient's own (`otpToken` signs them in), so they are not stored.
 * Any other link comes back as it was.
 */
export function withoutMailTokens(raw: string): string {
  const url = parsed(raw);
  const id = url && linkedInJob(url);
  return id ? `https://www.linkedin.com/jobs/view/${id}/` : raw;
}
