/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Button, Card, Checkbox, Field, Flash, Hint, Input, Notice, PageHeader, PillCheckbox, Select, TagListInput, Textarea } from '../ui';
import type { FlashMessage } from '../flash';
import { REGIONS } from '../../countries';
import { countryChip, placeName, workplaceName } from '../../i18n/places';
import { originalOf, type EditField, type EditableJob, type ManualEdits } from '../../jobs/manual-edits';
import { formatRelative } from '../format';
import { WORKPLACE_CHOICES, type Collision, type FormRefusal } from '../job-edit-form';
import { t } from '../../i18n/t';

/*
 * "Edit job details" (ADR 1076): the posting's facts as stored, in one form.
 * A corrected field says so beside it, with the value the source gave and a
 * Restore button. Save writes the correction and, only when the person ticks
 * it, re-scores the job with one AI call; otherwise the score is marked as
 * waiting for a recalculation.
 */

export interface JobEditProps {
  id: number;
  /** The posting's title as stored, for the page's heading. */
  storedTitle: string;
  values: EditableJob;
  /** The countries as the form last sent them (a refused save keeps what was typed). */
  countryLines?: string[];
  edits: ManualEdits;
  base: string;
  refusal: FormRefusal | null;
  collisions: Collision[];
  /** A fit score exists and could be recalculated (a running search). */
  canRecalc: boolean;
  /** What a recalculation costs, worded by the ledger (cost-hint.ts). */
  recalcHint: string;
  /** The box as the person left it on a refused save. */
  recalc: boolean;
  flash: FlashMessage | null;
}

const FIELD_ID: Record<EditField, string> = {
  title: 'edit-title',
  employer: 'edit-employer',
  location: 'edit-location',
  workplace: 'edit-workplace',
  countries: 'edit-countries',
  regions: 'edit-regions',
  url: 'edit-url',
  description: 'edit-description',
};

/** The source's value, said in words for the line under a corrected field. */
function originalWords(field: EditField, value: unknown): string {
  if (value === null || value === undefined || value === '') return t('jobEdit.originalEmpty');
  if (field === 'workplace') return workplaceName(value as EditableJob['workplace']);
  if (Array.isArray(value)) return value.length === 0 ? t('jobEdit.originalEmpty') : value.map((c) => placeName(c)).join(', ');
  const text = String(value);
  return text.length > 140 ? `${text.slice(0, 140)}…` : text;
}

/** Under a corrected field: when, what the source said, and Restore. */
const EditedLine: FC<{ id: number; field: EditField; edits: ManualEdits }> = ({ id, field, edits }) => {
  const entry = edits.fields[field];
  if (!entry) return null;
  return (
    <div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-ink-faint" data-edited={field}>
      <span>
        {t('jobEdit.edited', { when: formatRelative(new Date(entry.editedAt)) })}{' '}
        <span>{t('jobEdit.importedWas')}</span>{' '}
        <span translate="no" class="text-ink-muted">
          {originalWords(field, originalOf(edits, field))}
        </span>
      </span>
      <button
        type="submit"
        formaction={`/jobs/${id}/edit/restore`}
        formnovalidate
        name="field"
        value={field}
        class="rounded text-accent hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        aria-label={t('jobEdit.restoreNamed', { field: t(`jobEdit.field.${field}`) })}
      >
        {t('jobEdit.restore')}
      </button>
    </div>
  );
};

const invalid = (refusal: FormRefusal | null, field: EditField) => (refusal?.field === field ? { 'aria-invalid': 'true', 'aria-describedby': 'edit-error', autofocus: true } : {});

export const JobEditPage: FC<JobEditProps> = (p) => {
  const v = p.values;
  return (
    <Layout title={t('jobEdit.title')} active="jobs">
      <PageHeader title={t('jobEdit.title')} back={{ href: `/jobs/${p.id}`, label: p.storedTitle, labelIsData: true }}>
        {t('jobEdit.intro')}
      </PageHeader>
      <Flash flash={p.flash} />
      {p.refusal && (
        <Notice tone="danger" role="alert" class="mb-4">
          <span id="edit-error">
            <a href={`#${FIELD_ID[p.refusal.field]}`} class="underline">
              {t(`jobEdit.field.${p.refusal.field}`)}
            </a>
            {': '}
            {t(p.refusal.key, p.refusal.params)}
          </span>
        </Notice>
      )}
      {p.collisions.length > 0 && (
        <Notice tone="warn" role="alert" class="mb-4">
          <p>{t('jobEdit.collision.intro')}</p>
          <ul class="mt-1.5 list-disc ps-5">
            {p.collisions.map((c) => (
              <li>
                <a href={`/jobs/${c.id}`} class="underline" translate="no" target="_blank" rel="noopener">
                  {c.title}
                </a>{' '}
                · {t(c.why === 'link' ? 'jobEdit.collision.link' : 'jobEdit.collision.role')}
              </li>
            ))}
          </ul>
          <p class="mt-1.5">{t('jobEdit.collision.never')}</p>
        </Notice>
      )}
      <form method="post" action={`/jobs/${p.id}/edit`} class="space-y-4" data-job-edit novalidate>
        <input type="hidden" name="base" value={p.base} />
        <Card class="space-y-4 p-5">
          <div>
            <Field label={t('jobEdit.field.title')}>
              <Input id={FIELD_ID.title} name="title" value={v.title} required maxlength={300} translate="no" {...invalid(p.refusal, 'title')} />
            </Field>
            <EditedLine id={p.id} field="title" edits={p.edits} />
          </div>
          <div>
            <Field label={t('jobEdit.field.employer')} hint={t('jobEdit.employerHint')}>
              <Input id={FIELD_ID.employer} name="employer" value={v.employer ?? ''} maxlength={200} translate="no" {...invalid(p.refusal, 'employer')} />
            </Field>
            <EditedLine id={p.id} field="employer" edits={p.edits} />
          </div>
          <div>
            <Field label={t('jobEdit.field.url')} hint={t('jobEdit.urlHint')}>
              <Input id={FIELD_ID.url} name="url" type="url" value={v.url} maxlength={2000} dir="ltr" inputmode="url" {...invalid(p.refusal, 'url')} />
            </Field>
            <EditedLine id={p.id} field="url" edits={p.edits} />
          </div>
        </Card>

        <Card class="space-y-4 p-5">
          <fieldset class="space-y-4">
            <legend class="text-label text-ink">{t('jobEdit.placeLegend')}</legend>
            <div>
              <Field label={t('jobEdit.field.workplace')}>
                <Select id={FIELD_ID.workplace} name="workplace" {...invalid(p.refusal, 'workplace')}>
                  {WORKPLACE_CHOICES.map((w) => (
                    <option value={w} selected={v.workplace === w}>
                      {workplaceName(w)}
                    </option>
                  ))}
                </Select>
              </Field>
              <EditedLine id={p.id} field="workplace" edits={p.edits} />
            </div>
            <div>
              <div id={FIELD_ID.countries} {...(p.refusal?.field === 'countries' ? { 'aria-invalid': 'true' } : {})}>
                <TagListInput
                  label={t('jobEdit.field.countries')}
                  hint={t('jobEdit.countriesHint')}
                  name="countries"
                  values={p.countryLines ?? v.countries.map(countryChip)}
                  rows={2}
                  picker="countries"
                />
              </div>
              <EditedLine id={p.id} field="countries" edits={p.edits} />
            </div>
            <div>
              <div class="text-label text-ink" id={FIELD_ID.regions}>{t('jobEdit.field.regions')}</div>
              <Hint class="mt-0.5">{t('jobEdit.regionsHint')}</Hint>
              <div class="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-labelledby={FIELD_ID.regions}>
                {REGIONS.map((r) => (
                  <PillCheckbox name="regions" value={r.code} checked={v.regions.includes(r.code)}>
                    {r.flag ? `${r.flag} ${placeName(r.code)}` : placeName(r.code)}
                  </PillCheckbox>
                ))}
              </div>
              <EditedLine id={p.id} field="regions" edits={p.edits} />
            </div>
            <div>
              <Field label={t('jobEdit.field.location')} hint={t('jobEdit.locationHint')}>
                <Input id={FIELD_ID.location} name="location" value={v.location} maxlength={300} translate="no" {...invalid(p.refusal, 'location')} />
              </Field>
              <EditedLine id={p.id} field="location" edits={p.edits} />
            </div>
          </fieldset>
        </Card>

        <Card class="space-y-3 p-5">
          <Field label={t('jobEdit.field.description')} hint={t('jobEdit.descriptionHint')}>
            <Textarea id={FIELD_ID.description} name="description" rows={14} translate="no" {...invalid(p.refusal, 'description')}>
              {v.description}
            </Textarea>
          </Field>
          <EditedLine id={p.id} field="description" edits={p.edits} />
        </Card>

        <Card class="space-y-3 p-5">
          <Hint>{t('jobEdit.notEditable')}</Hint>
          {p.canRecalc ? (
            <div>
              <Checkbox name="recalc" value="1" checked={p.recalc}>
                {t('jobEdit.recalc')}
              </Checkbox>
              <Hint class="mt-0.5 ps-6">{p.recalcHint}</Hint>
            </div>
          ) : (
            <Hint>{t('jobEdit.recalcUnavailable')}</Hint>
          )}
          {p.collisions.length > 0 && (
            <Checkbox name="confirm" value="1">
              {t('jobEdit.collision.confirm')}
            </Checkbox>
          )}
          <div class="flex flex-wrap items-center gap-3 pt-1">
            <Button type="submit">{t('jobEdit.save')}</Button>
            <Button href={`/jobs/${p.id}`} variant="secondary" data-cancel data-confirm={t('jobEdit.discardConfirm')}>
              {t('jobEdit.cancel')}
            </Button>
          </div>
        </Card>
      </form>
      <script type="module" dangerouslySetInnerHTML={{ __html: "import { mountChipEditors } from '/static/chips.mjs';\nimport { mountCountryPickers } from '/static/countries.mjs';\nimport { guardUnsaved } from '/static/job-edit.mjs';\nmountChipEditors();\nmountCountryPickers();\nguardUnsaved(document.querySelector('form[data-job-edit]'));" }} />
    </Layout>
  );
};
