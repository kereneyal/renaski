/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Badge, Button, Card, CardHeader, Empty, Hint, Notice, Select } from '../ui';
import type { Tone } from '../format';
import { formatDateTime } from '../../i18n/format';
import { PACK_LANGUAGES, type PackLanguage } from '../../stories/pack';
import type { BriefLabel, BriefPoint } from '../../stories/hiring-brief';
import type { StoryEvidence } from '../../stories/model';
import type { HiringBriefRecord } from '../../stories/store';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * The Hiring Intelligence Brief card (ADR 1059) on the story pack page. Each
 * point shows its label beside it — Explicit (with the posting's words),
 * Strong inference, Hypothesis — and the card says, once, that none of it is
 * a fact about the company. A strength lists the verified evidence it rests
 * on. Model text is rendered in the language it was asked for, `dir="auto"`.
 */

/** An evidence item's first line, without markdown emphasis, cut to a line's length; the whole text is the tooltip. */
const EVIDENCE_LINE = 160;
const evidenceLine = (text: string) => {
  const first = (text.replace(/\*\*/g, '').split(/\r?\n/).find((l) => l.trim()) ?? '').trim();
  return first.length > EVIDENCE_LINE ? `${first.slice(0, EVIDENCE_LINE - 1)}…` : first;
};

const LABEL_TONE: Record<BriefLabel, Tone> = { explicit: 'ok', strong_inference: 'info', hypothesis: 'warn' };

const LabelBadge: FC<{ label: BriefLabel }> = ({ label }) => (
  <Badge tone={LABEL_TONE[label]} size="sm">
    {t(`hiringBrief.label.${label}` as MessageKey)}
  </Badge>
);

const Points: FC<{ title: string; points: BriefPoint[]; lang: string }> = ({ title, points, lang }) =>
  points.length === 0 ? null : (
    <div>
      <p class="text-label text-ink">{title}</p>
      <ul class="mt-1 grid gap-1.5">
        {points.map((p) => (
          <li class="text-sm text-ink">
            <span class="me-1.5">
              <LabelBadge label={p.label} />
            </span>
            <span lang={lang} dir="auto">
              {p.text}
            </span>
            {p.quote ? (
              <span class="mt-0.5 block text-meta text-ink-muted">
                {t('hiringBrief.quote')}{' '}
                <q translate="no" dir="auto">
                  {p.quote}
                </q>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );

const Lines: FC<{ title: string; items: string[]; lang: string }> = ({ title, items, lang }) =>
  items.length === 0 ? null : (
    <div>
      <p class="text-label text-ink">{title}</p>
      <ul class="mt-1 list-disc ps-5 text-sm text-ink" lang={lang} dir="auto">
        {items.map((i) => (
          <li>{i}</li>
        ))}
      </ul>
    </div>
  );

export const HiringBriefCard: FC<{ roundId: number; record: HiringBriefRecord | null; language: PackLanguage; evidence: StoryEvidence[] }> = ({ roundId, record, language, evidence }) => {
  const b = record?.brief;
  const lang = record?.language ?? language;
  const evidenceText = (r: { source: 'career' | 'claim'; id: number }) => evidence.find((e) => e.source === r.source && e.id === r.id)?.text ?? null;
  return (
    <Card class="mb-5" id="hiring-brief">
      <CardHeader title={t('hiringBrief.title')} info={t('hiringBrief.info')}>
        {record ? <Badge tone="neutral">{t('hiringBrief.version', { version: record.version })}</Badge> : null}
      </CardHeader>
      {record && b ? (
        <>
          <p class="text-meta text-ink-muted">
            {formatDateTime(record.createdAt, { dateStyle: 'medium', timeStyle: 'short' })} · <span translate="no">{record.model}</span>
          </p>
          <Notice tone="warn" class="mt-3">
            {t('hiringBrief.notFacts')}
          </Notice>
          <div class="mt-4 grid gap-4 md:grid-cols-2">
            <Points title={t('hiringBrief.need')} points={b.hiringNeed} lang={lang} />
            <Points title={t('hiringBrief.hidden')} points={b.hiddenExpectations} lang={lang} />
          </div>
          {b.committee.length > 0 ? (
            <section class="mt-5" aria-labelledby="hb-committee">
              <h3 id="hb-committee" class="text-entity text-ink">
                {t('hiringBrief.committee')}
              </h3>
              <Hint>{t('hiringBrief.committeeNote')}</Hint>
              <div class="mt-2 grid gap-3 md:grid-cols-2">
                {b.committee.map((c) => (
                  <div class="rounded-md border border-line p-3">
                    <Points title={c.role} points={c.focus} lang={lang} />
                  </div>
                ))}
              </div>
            </section>
          ) : null}
          <section class="mt-5" aria-labelledby="hb-scorecard">
            <h3 id="hb-scorecard" class="text-entity text-ink">
              {t('hiringBrief.scorecard')}
            </h3>
            <div class="mt-2 grid gap-4 md:grid-cols-3">
              <Points title={t('hiringBrief.priorities')} points={b.scorecard.priorities} lang={lang} />
              <Points title={t('hiringBrief.dealBreakers')} points={b.scorecard.dealBreakers} lang={lang} />
              <Points title={t('hiringBrief.success')} points={b.scorecard.successCriteria} lang={lang} />
            </div>
          </section>
          <section class="mt-5" aria-labelledby="hb-positioning">
            <h3 id="hb-positioning" class="text-entity text-ink">
              {t('hiringBrief.positioning')}
            </h3>
            <div class="mt-2 grid gap-4 md:grid-cols-2">
              <div>
                <p class="text-label text-ink">{t('hiringBrief.strengths')}</p>
                {b.positioning.strengths.length === 0 ? (
                  <Hint>{t('hiringBrief.noStrengths')}</Hint>
                ) : (
                  <ul class="mt-1 grid gap-2">
                    {b.positioning.strengths.map((s) => (
                      <li class="text-sm text-ink">
                        {s.requirement ? (
                          <span class="block font-medium" lang={lang} dir="auto">
                            {s.requirement}
                          </span>
                        ) : null}
                        <span lang={lang} dir="auto">
                          {s.text}
                        </span>
                        <ul class="mt-0.5 text-meta text-ink-muted">
                          {s.evidence.map((r) => {
                            const full = evidenceText(r);
                            return full ? (
                              <li translate="no" dir="auto" title={full}>
                                • {evidenceLine(full)}
                              </li>
                            ) : (
                              <li>• {t('hiringBrief.evidenceGone')}</li>
                            );
                          })}
                        </ul>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {b.positioning.gaps.length > 0 ? (
                <div>
                  <p class="text-label text-ink">{t('hiringBrief.gaps')}</p>
                  <ul class="mt-1 grid gap-1.5 text-sm text-ink">
                    {b.positioning.gaps.map((g) => (
                      <li lang={lang} dir="auto">
                        {g.requirement ? <span class="font-medium">{g.requirement}: </span> : null}
                        {g.text}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </section>
          <section class="mt-5 grid gap-4 md:grid-cols-2">
            <Lines title={t('hiringBrief.likely')} items={b.questions.likely} lang={lang} />
            <Lines title={t('hiringBrief.toAsk')} items={b.questions.toAsk} lang={lang} />
          </section>
        </>
      ) : (
        <Empty bare title={t('hiringBrief.none')}>
          {t('hiringBrief.noneHint')}
        </Empty>
      )}
      <form method="post" action={`/interviews/${roundId}/stories/hiring-brief`} class="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-3">
        <label class="grid gap-1 text-note text-ink-muted">
          {t('storyPack.form.language')}
          <Select name="language" class="w-auto">
            {PACK_LANGUAGES.map((l) => (
              <option value={l} selected={l === lang}>
                {t(`storyPack.language.${l}` as MessageKey)}
              </option>
            ))}
          </Select>
        </label>
        <Button variant={record ? 'secondary' : 'primary'}>{record ? t('hiringBrief.regenerate') : t('hiringBrief.generate')}</Button>
        <Hint>{t('hiringBrief.generateHint')}</Hint>
      </form>
    </Card>
  );
};
