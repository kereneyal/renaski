// `npm run drill:manual-company` — a pasted posting keeps the company it was typed with (#614).
// Runs on a temporary database, or the one RENASKI_DRILL_DATABASE names (drill-guard). The AI is a
// fake that answers from a script: no provider is called and no network is used.
import './drill-guard';
import assert from 'node:assert/strict';
import { prisma } from '../db';
import { AtsType } from '../generated/prisma/client';
import { createManualJob } from '../jobs/manual-job';
import { manualCompanyToken } from '../jobs/manual-company';
import { companyForPrompt } from '../employer';
import { buildCoverPrompt } from '../resume/prompts';
import { generateCoverLetter, type CoverOutcome } from '../resume/cover-letter';
import type { AiCallRequest, AiCallResult } from '../ai-runtime';

const DESCRIPTION = 'תיאור תפקיד סינתטי לצורכי בדיקה בלבד. '.repeat(10);
const RESUME_TEXT = 'Synthetic Candidate\nSenior engineer. Built internal tools and led a small delivery team.\nSkills: TypeScript, PostgreSQL.';

async function storeJob(companyName: string, title: string) {
  const result = await createManualJob(
    { companyName, title, url: '', location: '', description: `${title} — ${DESCRIPTION}`, salaryMin: undefined, salaryMax: undefined },
    { classify: false },
  );
  return prisma.job.findUniqueOrThrow({
    where: { id: result.job.id },
    include: { company: { select: { name: true, atsType: true } } },
  });
}

function companyLineOf(job: Awaited<ReturnType<typeof storeJob>>): string {
  const prompt = buildCoverPrompt('resume', { title: job.title, companyName: companyForPrompt(job.employer, job.company), location: '', description: job.description }, { tone: 'warm' });
  return prompt.user.split('\n').find((line) => line.startsWith('Company: ')) ?? '';
}

/** A fake runtime: each reply is the next letter in `letters`; every request is recorded. */
function fakeAi(letters: string[]) {
  const requests: AiCallRequest[] = [];
  return {
    requests,
    complete: async (req: AiCallRequest): Promise<AiCallResult | null> => {
      requests.push(req);
      const letter = letters[Math.min(requests.length - 1, letters.length - 1)];
      return { text: JSON.stringify({ letter, keywords_used: [], gaps_acknowledged: [] }), providerId: 'claude_code' as AiCallResult['providerId'], model: 'fake', viaFallback: false, ledgerIds: [] };
    },
    async unparsed(): Promise<void> {},
  };
}

const LETTER = (greeting: string) => `${greeting}\n\nI am interested in this role. I lead small teams and I build internal tools.\n\nI would bring steady delivery to your group. Thank you, and I am available to talk.\n\nBest,\nSynthetic Candidate`;

async function coverFor(job: Awaited<ReturnType<typeof storeJob>>, ai: ReturnType<typeof fakeAi>, addressee?: string): Promise<CoverOutcome> {
  const resume = await prisma.resume.create({
    data: { name: 'Synthetic resume', sourceFilename: 'synthetic.txt', mimeType: 'text/plain', original: Buffer.from(RESUME_TEXT), text: RESUME_TEXT, version: 1 },
  });
  return generateCoverLetter(
    { id: resume.id, text: RESUME_TEXT, version: 1 },
    { id: job.id, title: job.title, companyName: companyForPrompt(job.employer, job.company), location: '', description: job.description },
    { tone: 'warm', ai, addressee },
  );
}

async function main() {
  const bank = await storeJob('בנק הפועלים', 'מוביל.ת מהלכי ייזום');
  const digital = await storeJob('מערך הדיגיטל הלאומי', 'מוביל.ת מהלכי ייזום');

  // Two companies, each job under the one its own name gives.
  assert.notEqual(bank.companyId, digital.companyId, 'two Hebrew company names must not share one company row');
  assert.equal(bank.company.name, 'בנק הפועלים');
  assert.equal(digital.company.name, 'מערך הדיגיטל הלאומי');
  assert.equal(companyLineOf(digital), 'Company: מערך הדיגיטל הלאומי');
  assert.equal(companyLineOf(bank), 'Company: בנק הפועלים');

  // The same name again is the same company, not a second row.
  const again = await storeJob('מערך הדיגיטל הלאומי', 'תפקיד נוסף');
  assert.equal(again.companyId, digital.companyId, 'the same name must reuse its company');

  // Spacing and NFC/NFD: one company, stored and shown as the canonical name.
  const spaced = await storeJob('  Acme   ישראל ', 'Engineer');
  const tight = await storeJob('Acme ישראל', 'Engineer 2');
  assert.equal(spaced.companyId, tight.companyId, 'extra inner spacing is the same company');
  assert.equal(spaced.company.name, 'Acme ישראל');
  assert.equal(companyLineOf(spaced), 'Company: Acme ישראל');
  const nfd = await storeJob('Société Générale'.normalize('NFD'), 'Engineer 3');
  const nfc = await storeJob('Société Générale', 'Engineer 4');
  assert.equal(nfd.companyId, nfc.companyId, 'NFC and NFD spellings are one company');
  assert.equal(nfd.company.name, 'Société Générale');

  // A legacy row with the old ASCII token and its exact name is still reused.
  const legacy = await prisma.company.upsert({
    where: { atsType_atsToken: { atsType: AtsType.MANUAL, atsToken: 'legacy-co' } },
    update: {},
    create: { name: 'Legacy Co', atsType: AtsType.MANUAL, atsToken: 'legacy-co', active: false },
  });
  const legacyJob = await storeJob('Legacy Co', 'Engineer');
  assert.equal(legacyJob.companyId, legacy.id, 'a legacy company with the exact name is reused');

  // A legacy row whose token is ours but whose name is another company is never chosen.
  await prisma.company.create({ data: { name: 'שם אחר לגמרי', atsType: AtsType.MANUAL, atsToken: manualCompanyToken('שם שנבדק'), active: false } });
  await assert.rejects(() => storeJob('שם שנבדק', 'Engineer'), /does not carry its name/);

  // "Acme ישראל" must not be filed under "Acme" (its old slug collided).
  const acme = await storeJob('Acme', 'Engineer');
  assert.notEqual(acme.companyId, spaced.companyId, 'Acme and Acme ישראל are different companies');

  // Cover letter with a fake AI (#614, ADR 0021).
  // 1. The first letter greets the wrong company; the second greets the right one: one retry, saved.
  const ai1 = fakeAi([LETTER('Hi בנק הפועלים team,'), LETTER('Hi מערך הדיגיטל הלאומי team,')]);
  const ok = await coverFor(digital, ai1);
  assert.equal(ok.kind, 'ok', 'a retry that names the right company is saved');
  assert.equal(ai1.requests.length, 2, 'exactly one retry');
  assert.ok((ai1.requests.at(0)?.user ?? '').includes('Company: מערך הדיגיטל הלאומי'), 'the first prompt carries the stored name verbatim');
  assert.ok((ai1.requests.at(1)?.user ?? '').includes('Company: מערך הדיגיטל הלאומי'), 'the retry carries the same name');
  if (ok.kind === 'ok') assert.ok(ok.row.text.startsWith('Hi מערך הדיגיטל הלאומי team,'));

  // 2. Both letters greet another company: refused, nothing saved, no third call.
  const ai2 = fakeAi([LETTER('Hi בנק הפועלים team,'), LETTER('Hi בנק הפועלים team,')]);
  const refused = await coverFor(digital, ai2);
  assert.equal(refused.kind, 'blocked', 'a letter that names another company twice is refused');
  assert.equal(ai2.requests.length, 2, 'no third attempt');
  const saved = await prisma.coverLetter.count({ where: { jobId: digital.id, text: { contains: 'בנק הפועלים' } } });
  assert.equal(saved, 0, 'the wrong letter is not stored');

  // 3. RTL marks around the name in the greeting are accepted without changing the name.
  const ai3 = fakeAi([LETTER('Hi ‏מערך הדיגיטל הלאומי‏ team,')]);
  const rtl = await coverFor(digital, ai3);
  assert.equal(rtl.kind, 'ok', 'RTL marks around the name are tolerated');
  assert.equal(ai3.requests.length, 1);

  // 4. An explicit addressee is not checked against the company.
  const ai4 = fakeAi([LETTER('Hi Dana,')]);
  const addressed = await coverFor(digital, ai4, 'Dana');
  assert.equal(addressed.kind, 'ok', 'a named addressee is not a false rejection');

  // 5. Two consecutive postings of different companies share no prompt or state.
  const aiA = fakeAi([LETTER('Hi מערך הדיגיטל הלאומי team,')]);
  const aiB = fakeAi([LETTER('Hi Acme ישראל team,')]);
  await coverFor(digital, aiA);
  const second = await coverFor(spaced, aiB);
  assert.equal(second.kind, 'ok');
  assert.ok((aiB.requests.at(0)?.user ?? '').includes('Company: Acme ישראל'));
  assert.ok(!(aiB.requests.at(0)?.user ?? '').includes('מערך הדיגיטל הלאומי'), 'no context leaks from the previous posting');

  console.log('manual-company drill: ok');
}

main()
  .catch((err) => {
    console.error('manual-company drill: FAILED', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
