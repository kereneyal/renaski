import { prisma } from '../db';
import { readStructure } from '../resume/json-resume';
import { structureFromText } from '../resume/structure-from-text';
import { SETTINGS_ID } from '../settings';
import { firstNameOf } from './greeting';

/*
 * Reads the two sources of the greeting's name: the one typed on Settings →
 * General, and the first name the person's resume gives (the default resume,
 * else the newest; the anchored reading of its shape when there is one, else
 * the built-in reader's first line). No AI, nothing written.
 */

export interface GreetingNames {
  typed: string | null;
  fromResume: string | null;
}

export async function loadGreetingNames(): Promise<GreetingNames> {
  const [row, resume] = await Promise.all([
    prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { preferredName: true } }),
    prisma.resume.findFirst({
      where: { hidden: false },
      orderBy: [{ isDefault: 'desc' }, { id: 'desc' }],
      select: { structure: true, text: true },
    }),
  ]);
  const header = resume ? (readStructure(resume.structure)?.basics?.name ?? structureFromText(resume.text).basics?.name ?? null) : null;
  return { typed: row?.preferredName ?? null, fromResume: firstNameOf(header) };
}
