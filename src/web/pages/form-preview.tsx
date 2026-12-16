/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Button, Card, CardHeader, Empty, Field, Hint, PageHeader, Notice } from '../ui';
import { fillCounts, type PlannedField } from '../../forms/fill-preview';
import { t } from '../../i18n/t';

/** The form the person types the fields into, and the preview once it has run. */
export const FormPreviewPage: FC<{ fields: string; planned: PlannedField[] | null; left: number; answerCount: number }> = ({
  fields,
  planned,
  left,
  answerCount,
}) => (
  <Layout title={t('formPreview.title')} active="applications">
    <PageHeader title={t('formPreview.title')}>{t('formPreview.intro')}</PageHeader>
    <div class="space-y-4">
      <Card>
        <CardHeader title={t('formPreview.fieldsLabel')} />
        <form method="post" action="/forms/preview" class="space-y-3">
          <Field label={t('formPreview.fieldsLabel')} hint={t('formPreview.fieldsHint')}>
            <textarea name="fields" rows={8} class="w-full rounded-md border border-line bg-surface p-2 text-sm text-ink" required>
              {fields}
            </textarea>
          </Field>
          <Button>{t('formPreview.run')}</Button>
        </form>
        <Hint class="mt-3">{t('formPreview.neverSubmits')}</Hint>
      </Card>
      {planned === null ? null : planned.length === 0 ? (
        <Empty title={t('formPreview.noFields')} bare={false} />
      ) : (
        <Card>
          <CardHeader title={t('formPreview.resultTitle')} />
          {answerCount === 0 && <Notice tone="warn">{t('formPreview.noAnswers')}</Notice>}
          {left > 0 && <Notice tone="warn">{t('formPreview.left', { n: left })}</Notice>}
          <ol class="mt-3 divide-y divide-line">
            {planned.map((p) => (
              <li class="py-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  {/* The form's own words: data. */}
                  <span class="break-words text-sm text-ink" translate="no">
                    {p.label}
                    {p.required ? ' *' : ''}
                  </span>
                  <span class={`text-meta ${p.status === 'filled' ? 'text-ok' : 'text-warn'}`}>
                    {t(`formPreview.status.${p.status}`)}
                  </span>
                </div>
                {p.value !== null ? (
                  <p class="mt-2 whitespace-pre-line break-words rounded-md border border-line bg-surface p-2 text-sm text-ink" translate="no">
                    {p.value}
                  </p>
                ) : (
                  <Hint class="mt-1">{t('formPreview.yours')}</Hint>
                )}
                {p.overLimit && p.maxLength !== null && <Hint class="mt-1">{t('formPreview.overLimit', { max: p.maxLength })}</Hint>}
              </li>
            ))}
          </ol>
          <Hint class="mt-3">
            {(() => {
              const c = fillCounts(planned);
              return t('formPreview.summary', { filled: c.filled, sensitive: c.sensitive, empty: c.empty });
            })()}
          </Hint>
        </Card>
      )}
    </div>
  </Layout>
);
