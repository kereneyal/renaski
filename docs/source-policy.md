# Source policy

This page records what Renaski reads, how it reads it, and why it
is allowed to (spec §7.3). The rules come from ADR 0005 and its addenda, ADR
0019 (source health), ADR 0034 (keyed sources), ADR 0035 (pacing and
conditional requests), ADR 0036 (watchlist) and ADR 0062 (rows the user
brings). Every value of `AtsType` in `prisma/schema.prisma` has a row below;
`src/source-policy-doc.test.ts` fails when one is missing.

## Order of preference

1. A posting the person pastes (`/jobs/new`) or saves into a folder.
2. Official APIs and feeds a vendor or a public service publishes.
3. Public ATS boards, one company at a time (`/companies`).
4. RSS and Atom feeds.
5. Job-alert mail the person already gets. Not built yet; Gmail is a Phase 7
   integration and needs approval.
6. Scraping. It is not a source here. Nothing parses a page that a vendor did
   not publish as data, and nothing is a core dependency on one.

## Rules every source follows

- **Never:** LinkedIn, Indeed, Glassdoor, Wellfound, Workday (ADR 0005), and no
  automation of any of them. No CAPTCHA, login wall or bot check is bypassed:
  a challenge is reported as a failure and the source stops there.
- **robots.txt** is read before a site the watchlist adds (`src/robots.ts`,
  RFC 9309). A group that names an AI agent of an engine this install runs
  binds us, and a 5xx on robots.txt means "not allowed".
- **Keyed sources** (Adzuna, France Travail) run only with the person's own
  free account, under terms they accepted, with every obligation of the terms
  in code (ADR 0034). The keys live in the secret store (ADR 1002).
- **Pace:** at most one fetch walk at a time (an advisory lock). Requests are
  spaced at least 1 s apart, 250 ms after a 304, and never closer than a
  site's published `Crawl-delay` (`fetchers/source-order.ts`). Timeouts are
  10 s; a 5xx or a network failure is retried twice, and a 429 is waited out
  once only when `Retry-After` is 10 s or less (`src/http.ts`).
- **Conditional requests:** a source that makes one request per tick sends its
  ETag / Last-Modified and reads a 304 as "nothing new" (ADR 0035).
- **Health:** every read records its status, the failure streak and the last
  good read (`fetchers/source-health.ts`, ADR 0019). A source with a streak
  is shown under "Quiet sources" on `/companies`. An `empty` answer is not
  proof a board is alive; a source that stays empty ages into "silent".
- **What is kept:** the posting's text, its link and the fields the mapper
  reads. Nothing about a person is kept from a feed.
- **External text is data.** Every description reaches a model inside a fence
  (ADR 0022) and never as an instruction.

## Cadence

The fetch walk runs hourly, at a minute picked per install
(`schedule.ts:spreadMinute`), inside the hours the person allows
(`user-schedule.ts`). A watched company is read every hour, day or week as
chosen. Adzuna rows are read four times a day, the HN "Who is hiring" thread
once a month (plus its hourly re-read while it is current), and France
Travail's licence check once a day.

## Sources

Columns: what it is, how it is read, what it costs the source, what it does
not cover, and the basis for using it.

### One company at a time (public ATS boards)

The person adds a board on `/companies`; `ats-probe.ts:probeAts` confirms the
slug with the vendor before it is saved. Each reads one board per tick.

| AtsType | Access | Coverage limits | Basis |
|---|---|---|---|
| GREENHOUSE | `GET boards-api.greenhouse.io/v1/boards/{slug}/jobs` | only companies added by hand | vendor's public Job Board API |
| LEVER | `GET api.lever.co/v0/postings/{slug}` | as above; honours Lever's `Crawl-delay` | vendor's public postings API |
| ASHBY | `GET api.ashbyhq.com/posting-api/job-board/{slug}` | as above | vendor's public posting API |
| WORKABLE | `POST apply.workable.com/api/v3/accounts/{slug}/jobs` | list only, no description in the list | the board's own public API |
| SMARTRECRUITERS | `GET api.smartrecruiters.com/v1/companies/{slug}/postings` + one detail call a posting | a dead slug answers 200 with zero rows (gotcha 13) | vendor's public Posting API |
| RECRUITEE | `GET {slug}.recruitee.com/api/offers/` | as above | vendor's public careers API |
| BREEZY | `GET {slug}.breezy.hr/json` | as above | the board's own JSON |
| BAMBOOHR | `GET {slug}.bamboohr.com/careers/list` | a dead slug arrives as a refused redirect | the board's own JSON |
| PINPOINT | `GET {slug}.pinpointhq.com/postings.json` | as above | the board's own JSON |
| RIPPLING | `GET api.rippling.com/platform/api/ats/v1/board/{slug}/jobs` | as above | vendor's public board API |
| PERSONIO | `GET {slug}.jobs.personio.de/xml` | an unknown slug redirects and is refused | vendor's documented XML feed |
| TEAMTAILOR | `GET {host}/jobs.rss` (or `jobs.json`) | a custom domain only as the person's own token | vendor documents the feed as public |

### Many employers (aggregators)

One synthetic row each; the employer comes from the feed's own field, or is
"not named" (ADR 0056).

| AtsType | Access | Coverage limits | Basis |
|---|---|---|---|
| REMOTEOK | `GET remoteok.com/api` | remote only; first array item is metadata | public API |
| REMOTIVE | `GET remotive.com/api/remote-jobs?category=software-dev` | remote, software only | public API |
| ARBEITNOW | `GET arbeitnow.com/api/job-board-api`, a few pages | mostly Germany | public API |
| WEWORKREMOTELY | RSS per category at `weworkremotely.com/categories/remote-…` | remote only; ETag not stable | the site's RSS |
| LARAJOBS_RSS | `GET larajobs.com/feed` | Laravel / PHP only | the site's RSS |
| GOLANGPROJECTS | `GET golangprojects.com/rss.xml` | Go only | the site's RSS |
| JOBICY | `jobicy.com/?feed=job_feed`, one request per place | remote only | the site's feed |
| WORKINGNOMADS | `GET workingnomads.com/api/exposed_jobs/` | the latest ~30 postings | public API |
| HIMALAYAS | `GET himalayas.app/jobs/api`, per place | remote only | public API |
| FOURDAYWEEK | `GET 4dayweek.io/api/v2/jobs`, three pages | four-day-week roles only | public API |
| HN_HIRING | HN Algolia API, the monthly "Who is hiring" thread | mostly US and remote | public API |
| HN_JOBS | HN Algolia API, `tags=job`, last 14 days | YC companies | public API |
| DOU | RSS at `jobs.dou.ua/vacancies/feeds/` | Ukraine; personal, non-commercial use with the link kept | ADR 0005 table (2026-09-03) |
| DJINNI | RSS at `djinni.co/jobs/rss/` with the site's filters | Ukraine; location only from the filter | ADR 0005 table |
| SOLIDJOBS | `solid.jobs/public` offers API, three requests a tick | Poland | ADR 0005 table |
| DEVITJOBS | `GET {host}/rss` (germantechjobs.de, devitjobs.uk, devitjobs.nl) | DE, GB, NL | ADR 0005 table |
| LANDINGJOBS | `GET landing.jobs/feed` (Atom; `/api/` is disallowed) | Portugal and Europe | ADR 0005 table |
| JOBTECH | `GET jobsearch.api.jobtechdev.se/search`, at most three pages an hour | Sweden; CC0 | ADR 0005 table |
| ADZUNA | `api.adzuna.com/v1/api/jobs/{market}/search`, the person's key, four times a day, ten markets at most | snippets, not whole postings; "Jobs by Adzuna" shown | ADR 0034 |
| FRANCETRAVAIL | `api.francetravail.io` offers API, the person's client id; daily mirror and withdrawal | France only; licence obligations in code | ADR 0034, `docs/france-travail-reuse.md` |

Remotive and Remote OK ask, in their API terms (read 2026-12-30), to be named
as the source of each posting and linked back to. Every alert from them says
`Source: Remotive` / `Source: Remote OK` (`web/pages/attribution.tsx`), and the
row's link is the posting's page on that board. A job keeps one link, so the
employer's application is one click further, on the board's page. **Not fully
met:** a Remote OK row whose feed gives no usable page keeps the employer's
`apply_url` instead (`fetchers/remoteok.ts:postingLink`), and then has no link
back; how often that happens has not been measured on the live feed. A Remote
OK logo needs written permission and is never shown.

### Pages the person points at (watchlist)

| AtsType | Access | Coverage limits | Basis |
|---|---|---|---|
| FEED | the RSS / Atom URL the person gave, checked with `checkPostingUrl` every tick | what the feed carries | ADR 0036 |
| CAREER_PAGE | one `GET` of the page the person gave; only a hash of its text is kept, and a change alerts at most once a day | no postings, only "this page changed" | ADR 0036; robots.txt read first |
| BROWSER_PAGE | nothing is fetched; the person pastes the page's text | only what the person pastes | ADR 0036 addendum 2026-09-28 |

### Rows the person brings (no request at all)

| AtsType | Access | Coverage limits | Basis |
|---|---|---|---|
| MANUAL | a posting pasted on `/jobs/new` (or one URL the person asked to read, `jobs/posting-url.ts`) | one at a time | the person's own action |
| IMPORT | a file uploaded on `/jobs/import` | 5 MB, 2 000 rows | ADR 0062 |
| FOLDER | files in a folder on this computer, read-only | `.json`, `.jsonl`, `.csv`, `.tsv`, saved pages, PDF, `.docx` | ADR 0062 addendum |

## Israeli market

Most Israeli employers hire through Comeet, Greenhouse, Lever, Ashby,
SmartRecruiters, Recruitee, or their own careers page. What works today:

- **Greenhouse, Lever, Ashby, SmartRecruiters, and Recruitee boards** of
  Israeli companies are curated in the `il-product` starter pack
  (`src/starter-packs/catalog.json`, expanded in ADR 1065 and by the board check of
  2026-12-24 to 143 public boards, and after the catalog check of the same day 84) and can also be added one at a time on `/companies` or
  queried deterministically from `/discover` (`src/discover/runner.ts`).
- **Comeet** (`src/discover/comeet.ts`, ADR 0005 addendum 2026-11-30 and
  ADR 1065) is implemented as an isolated public careers-widget adapter for
  Job Discovery, gated by a dedicated kill switch
  (`AppSettings.discoverComeetEnabled = false` by default, plus
  `disabledSources`). It supports only public read-only widget tokens
  (`uid::token`) published on an employer's public career page, uses bounded
  retries/timeouts (`fetchWithRetry`), and remains **disabled by default**
  unless explicitly enabled after per-board provenance verification.
  Its pilot allowlist holds 12 Israeli employers since 2026-12-24
  (`docs/source-catalog/comeet-check-2026-12-24.md`).
  A Comeet-hosted careers page can also be watched as `CAREER_PAGE` or
  `BROWSER_PAGE`.
- **Techmap** (`mluggy/techmap`, ODbL v1.0) is excluded from MVP and is never
  bundled or fetched in production.
- **Pasting** a posting from any site, or saving it into a folder of
  postings, always works.

## Adding a starter-pack board

A board joins a pack (`src/starter-packs/catalog.json`) only when
`npm run board:check -- <candidates.json> --out <dir>` calls it verified: it
lists open postings, the vendor names it after the company (or, on Ashby and
Lever, most postings name it), and at least one posting is placed in the
pack's country. The check reads each public ATS API one request at a time,
1.2 s apart, and touches no database. Its report is committed under
`docs/source-catalog/`, with the candidates that failed; nothing unverified is
added, and no slug is guessed into the catalog.

## Adding a source

Read a neighbouring fetcher in `src/fetchers/` first, and add the
source's row here in the same PR, with its access, its limits and its basis.
A source that would need scraping, a bypass of a bot check, or text that its
robots.txt or terms refuse to us is not added; record it in ADR 0005's table
as rejected, with the date.
