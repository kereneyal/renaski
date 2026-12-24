import { AtsType, type Prisma, type PrismaClient } from '../generated/prisma/client';

/*
 * Which company an automatically imported posting belongs to (Phase 3, decision A).
 *
 * The employer is the company that is hiring. It is never Gmail, the alert
 * source, a board, or a generic ATS domain. Automatic import has no dedicated
 * per-source parser yet, so a name read from a mail is a guess and is never used
 * to create a company. The rules, in order:
 *
 *   1. An ATS tenant named by the posting's own link is used only when a stored
 *      company already has that exact tenant, and its name is the same employer.
 *      A tenant whose stored company has another name is a conflict.
 *   2. Otherwise, the one stored company whose name is the same employer, after
 *      Unicode NFC and case folding. Two or more matches are a conflict.
 *   3. Anything else is unresolved: nothing is written and nothing is created.
 *
 * Read-only: this function only reads. The caller decides whether to write.
 * It never calls a model and never invents a name.
 */

export interface AtsTenant {
  atsType: string;
  atsToken: string;
}

export type EmployerResolution = { kind: 'existing'; companyId: number } | { kind: 'unresolved' };

/** The name in one form: NFC, case folded, spaces collapsed. Two names are one employer only when this is equal. */
function sameEmployerName(a: string, b: string): boolean {
  const fold = (value: string): string => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  return fold(a) === fold(b);
}

type Client = Pick<PrismaClient | Prisma.TransactionClient, 'company'>;

export async function resolveEmployer(client: Client, input: { companyName: string; atsTenant: AtsTenant | null }): Promise<EmployerResolution> {
  const name = input.companyName.normalize('NFC').trim();
  if (name.length === 0) return { kind: 'unresolved' };

  if (input.atsTenant && (Object.values(AtsType) as string[]).includes(input.atsTenant.atsType)) {
    const tenant = await client.company.findFirst({
      where: { atsType: input.atsTenant.atsType as AtsType, atsToken: input.atsTenant.atsToken },
      select: { id: true, name: true },
    });
    if (tenant) {
      return sameEmployerName(tenant.name, name) ? { kind: 'existing', companyId: tenant.id } : { kind: 'unresolved' };
    }
  }

  const candidates = await client.company.findMany({
    where: { name: { equals: name, mode: 'insensitive' } },
    select: { id: true, name: true },
    take: 5,
  });
  const same = candidates.filter((company) => sameEmployerName(company.name, name));
  if (same.length !== 1) return { kind: 'unresolved' };
  return { kind: 'existing', companyId: same[0]!.id };
}
