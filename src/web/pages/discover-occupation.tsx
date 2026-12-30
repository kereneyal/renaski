/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { DiscoverListing, DiscoverProfile } from '../../generated/prisma/client';
import type { EmploymentFilter, OccupationFilter } from '../../discover/occupation-filter';
import { PROFILE_LICENSES } from '../../discover/occupation-fit';
import type { MessageKey } from '../../i18n/catalog';
import { currentLocale } from '../../i18n/locale';
import { t } from '../../i18n/t';
import { occupationById, TAXONOMY } from '../../occupations/taxonomy';
import { Badge, Checkbox, Disclosure, Field, Hint, Input, PillCheckbox, Select, Tag } from '../ui';

/*
 * The occupation half of /discover (ADR 1083): the filters, and the line
 * under a result that says what the listing is and what it asks for. Names
 * come from the taxonomy, which carries Hebrew and English: another
 * language reads the English, marked `lang="en"`.
 */

const EMPLOYMENT_KEY: Record<EmploymentFilter, MessageKey> = {
  'full-time': 'discover.filter.employment.fullTime',
  'part-time': 'discover.filter.employment.partTime',
  temporary: 'discover.filter.employment.temporary',
  freelance: 'discover.filter.employment.freelance',
};

function taxonomyName(entry: { en: string; he: string }): { text: string; lang: 'he' | 'en' | undefined } {
  const locale = currentLocale();
  if (locale === 'he') return { text: entry.he, lang: undefined };
  return { text: entry.en, lang: locale === 'en' ? undefined : 'en' };
}

const FAMILIES_BY_NAME = () =>
  [...TAXONOMY.families].sort((a, b) => taxonomyName(a).text.localeCompare(taxonomyName(b).text, currentLocale()));

export const OccupationFilterControls: FC<{ filter: OccupationFilter }> = ({ filter }) => (
  <>
    <Select name="family" aria-label={t('discover.filter.family')} class="!w-auto">
      <option value="">{t('discover.filter.family')}</option>
      {FAMILIES_BY_NAME().map((f) => {
        const name = taxonomyName(f);
        return (
          <option value={f.id} selected={filter.family === f.id} lang={name.lang}>
            {name.text}
          </option>
        );
      })}
    </Select>
    <Select name="employment" aria-label={t('discover.filter.employment')} class="!w-auto">
      <option value="">{t('discover.filter.employment')}</option>
      {(Object.keys(EMPLOYMENT_KEY) as EmploymentFilter[]).map((e) => (
        <option value={e} selected={filter.employment === e}>
          {t(EMPLOYMENT_KEY[e])}
        </option>
      ))}
    </Select>
    <Checkbox name="noExperience" value="1" checked={filter.noExperience}>
      {t('discover.filter.noExperience')}
    </Checkbox>
    <Checkbox name="noDegree" value="1" checked={filter.noDegree}>
      {t('discover.filter.noDegree')}
    </Checkbox>
  </>
);

type ListingOccupation = Pick<
  DiscoverListing,
  'occupationIds' | 'occupationConfidence' | 'taxonomyVersion' | 'experienceRequirement' | 'degreeRequirement' | 'employmentTypes' | 'requiredLicenses'
>;

/** What the listing is and what it asks for; nothing for a row not read yet. */
export const OccupationLine: FC<{ listing: ListingOccupation }> = ({ listing }) => {
  if (listing.taxonomyVersion === null) return null;
  const occupations = listing.occupationIds.map((id) => occupationById(id)).filter((o) => o !== undefined);
  const guess = listing.occupationConfidence === 'low';
  return (
    <div class="flex flex-wrap items-center gap-1.5">
      {occupations.length === 0 ? (
        <Badge tone="neutral">{t('discover.occupation.unknown')}</Badge>
      ) : (
        occupations.map((o) => {
          const name = taxonomyName(o);
          return guess ? (
            <Badge tone="neutral" wrap>
              <span lang={name.lang}>{t('discover.occupation.guess', { name: name.text })}</span>
            </Badge>
          ) : (
            <Badge tone="info">
              <span lang={name.lang}>{name.text}</span>
            </Badge>
          );
        })
      )}
      {listing.employmentTypes
        .filter((e): e is EmploymentFilter => e in EMPLOYMENT_KEY)
        .map((e) => (
          <Tag>{t(EMPLOYMENT_KEY[e])}</Tag>
        ))}
      {listing.experienceRequirement === 'none-required' && <Tag tone="ok">{t('discover.req.noExperience')}</Tag>}
      {listing.experienceRequirement === 'required' && <Tag>{t('discover.req.experience')}</Tag>}
      {listing.degreeRequirement === 'required' && <Tag>{t('discover.req.degree')}</Tag>}
      {listing.degreeRequirement === 'not-required' && <Tag tone="ok">{t('discover.req.noDegree')}</Tag>}
      {listing.degreeRequirement === 'advantage' && <Tag>{t('discover.req.degreeAdvantage')}</Tag>}
      {listing.experienceRequirement === 'unknown' && listing.degreeRequirement === 'unknown' && (
        <Tag>{t('discover.req.unstated')}</Tag>
      )}
      {listing.requiredLicenses.length > 0 && <Tag>{t('discover.req.license')}</Tag>}
    </div>
  );
};

const LICENSE_KEY: Record<(typeof PROFILE_LICENSES)[number], MessageKey> = {
  'driving-license-b': 'discover.seeker.license.drivingB',
  'driving-license-c': 'discover.seeker.license.drivingC',
  'driving-license-d': 'discover.seeker.license.drivingD',
  'forklift-license': 'discover.seeker.license.forklift',
  'nursing-license': 'discover.seeker.license.nursing',
  'teaching-license': 'discover.seeker.license.teaching',
  'electrician-license': 'discover.seeker.license.electrician',
  'cpa-license': 'discover.seeker.license.cpa',
  'firearm-license': 'discover.seeker.license.firearm',
};

type SeekerProfile = Pick<DiscoverProfile, 'occupationIds' | 'experienceYears' | 'hasDegree' | 'licenses'>;

/**
 * The occupations a profile looks for and what the seeker brings (ADR 1083).
 * Every field may stay empty: empty is "not stated", and the fit counts it
 * as neither a yes nor a no.
 */
export const SeekerFields: FC<{ profile: SeekerProfile | null }> = ({ profile }) => {
  const picked = new Set(profile?.occupationIds ?? []);
  const held = new Set(profile?.licenses ?? []);
  const degree = profile?.hasDegree === true ? 'yes' : profile?.hasDegree === false ? 'no' : '';
  return (
    <div class="space-y-4 rounded-md border border-line p-3.5">
      <fieldset>
        <legend class="text-label text-ink">{t('discover.seeker.occupations')}</legend>
        <Hint class="mt-0.5">{t('discover.seeker.occupationsHint')}</Hint>
        <div class="mt-2 space-y-1.5">
          {FAMILIES_BY_NAME().map((f) => {
            const members = TAXONOMY.occupations.filter((o) => o.familyId === f.id);
            const name = taxonomyName(f);
            const count = members.filter((o) => picked.has(o.id)).length;
            return (
              <Disclosure summary={<span lang={name.lang}>{name.text}</span>} count={count} open={count > 0}>
                <div class="mt-1.5 flex flex-wrap gap-2 ps-1">
                  {members.map((o) => {
                    const n = taxonomyName(o);
                    return (
                      <PillCheckbox name="occupationIds" value={o.id} checked={picked.has(o.id)}>
                        <span lang={n.lang}>{n.text}</span>
                      </PillCheckbox>
                    );
                  })}
                </div>
              </Disclosure>
            );
          })}
        </div>
      </fieldset>

      <div class="grid gap-4 sm:grid-cols-2">
        <Field label={t('discover.seeker.experienceYears')} hint={t('discover.seeker.unstatedHint')}>
          <Input
            type="number"
            name="experienceYears"
            min="0"
            max="60"
            inputmode="numeric"
            value={profile?.experienceYears != null ? String(profile.experienceYears) : ''}
          />
        </Field>
        <Field label={t('discover.seeker.degree')} hint={t('discover.seeker.unstatedHint')}>
          <Select name="hasDegree">
            <option value="" selected={degree === ''}>{t('discover.seeker.notStated')}</option>
            <option value="yes" selected={degree === 'yes'}>{t('discover.seeker.degreeYes')}</option>
            <option value="no" selected={degree === 'no'}>{t('discover.seeker.degreeNo')}</option>
          </Select>
        </Field>
      </div>

      <fieldset>
        <legend class="text-label text-ink">{t('discover.seeker.licenses')}</legend>
        <Hint class="mt-0.5">{t('discover.seeker.licensesHint')}</Hint>
        <div class="mt-2 flex flex-wrap gap-2">
          {PROFILE_LICENSES.map((l) => (
            <PillCheckbox name="licenses" value={l} checked={held.has(l)}>
              {t(LICENSE_KEY[l])}
            </PillCheckbox>
          ))}
        </div>
      </fieldset>
    </div>
  );
};
