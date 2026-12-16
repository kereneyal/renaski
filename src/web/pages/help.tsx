/** @jsxImportSource hono/jsx */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FC } from 'hono/jsx';
import { raw } from 'hono/html';
import type { MessageKey } from '../../i18n/catalog';
import { t } from '../../i18n/t';
import { Layout } from '../layout';
import { Card, PageHeader, Button, Empty } from '../ui';
import { Icon } from '../icons';
import {
  GUIDES,
  GUIDE_CATEGORIES,
  guideById,
  guidesInCategory,
  type Guide,
  type GuideCategory,
  type GuideKind,
} from '../help/guides';
import { isGuideCategory } from '../help/help-search';
import type { StartItem, StartProgress } from '../help/getting-started';
import { APP_ROOT } from '../../app-root';

/** Tutorial media is not part of every distribution: a guide shows its picture or video only when the file is there. */
const hasMedia = (src: string): boolean => existsSync(join(APP_ROOT, 'src', 'web', 'public', src.replace(/^\/static\//, '')));

const CATEGORY_LABEL: Record<GuideCategory, MessageKey> = {
  start: 'help.category.start',
  jobs: 'help.category.jobs',
  resume: 'help.category.resume',
  interviews: 'help.category.interviews',
  manage: 'help.category.manage',
};

const KIND_LABEL: Record<GuideKind, MessageKey> = {
  'quick-tip': 'help.kind.quickTip',
  'feature-tutorial': 'help.kind.featureTutorial',
  'complete-workflow': 'help.kind.completeWorkflow',
};

const KIND_BADGE_CLS: Record<GuideKind, string> = {
  'quick-tip': 'bg-surface-overlay text-ink-muted ring-line',
  'feature-tutorial': 'pill-info text-info ring-info/25',
  'complete-workflow': 'pill-ok text-ok ring-ok/25',
};

/**
 * The guide prose is English data (ADR 0061), like the model's own words:
 * wrap it with `lang="en" translate="no" dir="ltr"` so no translator touches it
 * and English sentences read cleanly left-to-right even when the app shell is RTL.
 */
const Prose: FC<{ children?: unknown }> = ({ children }) => (
  <span lang="en" translate="no" dir="ltr">
    {children}
  </span>
);

const ProseBlock: FC<{ class?: string; children?: unknown }> = ({ class: cls, children }) => (
  <div lang="en" translate="no" dir="ltr" class={cls}>
    {children}
  </div>
);

const GuideKindBadge: FC<{ kind: GuideKind }> = ({ kind }) => (
  <span class={`inline-flex items-center rounded-full px-2 py-0.5 text-meta font-medium ring-1 ring-inset ${KIND_BADGE_CLS[kind]}`}>
    {t(KIND_LABEL[kind])}
  </span>
);

function formatDurationMmSs(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

const GettingStarted: FC<{ items: StartItem[]; progress: StartProgress }> = ({ items, progress }) => (
  <Card class="mb-6">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-section text-ink">{t('help.gettingStarted')}</h2>
      <span class="text-note text-ink-muted tabular-nums">
        {t('help.start.progress', { done: progress.done, total: progress.total })}
      </span>
    </div>
    <div class="mb-4 h-1.5 w-full overflow-hidden rounded-full bg-surface-overlay">
      <div class="h-full rounded-full bg-accent-strong transition-all duration-300" style={`width:${progress.percent}%`} />
    </div>
    <ul class="space-y-2">
      {items.map((item) => (
        <li class="flex flex-wrap items-center gap-3">
          <Icon
            name={item.done ? 'circle-check' : 'circle'}
            size={18}
            class={item.done ? 'text-success shrink-0' : 'text-ink-faint shrink-0'}
          />
          <span class={`min-w-0 flex-1 text-sm ${item.done ? 'text-ink-muted line-through' : 'text-ink'}`}>
            {t(item.label)}
          </span>
          {!item.done && (
            <a href={item.href} class="shrink-0 text-note font-medium text-link hover:text-link-hover">
              {t(item.hrefLabel)} <span aria-hidden="true" class="rtl:hidden">→</span>
            </a>
          )}
        </li>
      ))}
    </ul>
    <div class="mt-4">
      <Button href="/welcome" variant={progress.complete ? 'secondary' : 'primary'} size="sm">
        {t('help.start.open')}
      </Button>
    </div>
  </Card>
);

const GuideCard: FC<{ guide: Guide }> = ({ guide }) => (
  <li class="min-w-0">
    <a
      href={`/help/${guide.id}`}
      class="flex h-full flex-col justify-between gap-3 rounded-lg border border-line bg-surface-raised p-4 transition-colors duration-150 hover:bg-surface-overlay"
    >
      <div>
        <div class="flex items-start gap-2.5">
          <span class="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface-overlay text-accent-strong">
            <Icon name={guide.icon} size={16} />
          </span>
          <div class="min-w-0 flex-1">
            <span class="block text-entity text-ink">
              <Prose>{guide.title}</Prose>
            </span>
            <span class="mt-1 block text-note text-ink-muted">
              <Prose>{guide.summary}</Prose>
            </span>
          </div>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2 border-t border-line pt-2.5 text-meta text-ink-faint">
        <GuideKindBadge kind={guide.kind} />
        <span class="tabular-nums">{t('help.meta.minutes', { n: guide.durationMinutes })}</span>
        <span aria-hidden="true">·</span>
        <span class="tabular-nums">{t('help.meta.steps', { n: guide.steps.length })}</span>
        {guide.video && hasMedia(guide.video.src) && (
          <span class="ms-auto inline-flex items-center gap-1 font-medium text-accent-strong">
            <Icon name="play" size={14} />
            <span>{t('help.meta.video')}</span>
            <span class="tabular-nums" translate="no">({formatDurationMmSs(guide.video.durationSeconds)})</span>
          </span>
        )}
      </div>
    </a>
  </li>
);

const CategoryFilterBar: FC<{ activeCategory?: GuideCategory; query: string }> = ({ activeCategory, query }) => {
  const qSuffix = query ? `&q=${encodeURIComponent(query)}` : '';
  return (
    <div class="mb-5 flex flex-wrap items-center gap-2">
      <a
        href={query ? `/help?q=${encodeURIComponent(query)}` : '/help'}
        class={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 text-note font-medium transition-colors duration-150 ${
          !activeCategory
            ? 'border-action bg-action text-on-action'
            : 'border-line bg-surface-raised text-ink-muted hover:bg-surface-overlay hover:text-ink'
        }`}
      >
        <span>{t('help.category.all')}</span>
        <span class="tabular-nums opacity-80" translate="no">({GUIDES.length})</span>
      </a>
      {GUIDE_CATEGORIES.map((cat) => {
        const count = guidesInCategory(cat).length;
        const active = activeCategory === cat;
        return (
          <a
            href={`/help?category=${cat}${qSuffix}`}
            class={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 text-note font-medium transition-colors duration-150 ${
              active
                ? 'border-action bg-action text-on-action'
                : 'border-line bg-surface-raised text-ink-muted hover:bg-surface-overlay hover:text-ink'
            }`}
          >
            <span>{t(CATEGORY_LABEL[cat])}</span>
            <span class="tabular-nums opacity-80" translate="no">({count})</span>
          </a>
        );
      })}
    </div>
  );
};

export const HelpCenterPage: FC<{
  query: string;
  category?: string;
  results: Guide[] | null;
  items: StartItem[];
  progress: StartProgress;
}> = ({ query, category, results, items, progress }) => {
  const activeCategory = isGuideCategory(category) ? category : undefined;
  const visibleCategories = activeCategory ? [activeCategory] : GUIDE_CATEGORIES;

  return (
    <Layout title={t('nav.help')} active="help">
      <PageHeader title={t('nav.help')}>{t('help.intro')}</PageHeader>

      {results === null && !activeCategory && <GettingStarted items={items} progress={progress} />}

      <form method="get" action="/help" class="mb-4 flex max-w-xl flex-wrap gap-2">
        {activeCategory && <input type="hidden" name="category" value={activeCategory} />}
        <input
          type="search"
          name="q"
          value={query}
          placeholder={t('help.searchPlaceholder')}
          aria-label={t('help.search')}
          class="min-w-0 flex-1 rounded-md border border-control bg-surface-raised px-3 py-[7px] text-sm text-ink placeholder:text-ink-faint shadow-sm focus:border-accent-strong focus:outline-none focus:ring-2 focus:ring-accent/25"
        />
        <Button type="submit" variant="secondary" size="sm">
          {t('help.search')}
        </Button>
        {(query.trim().length > 0 || activeCategory) && (
          <Button href="/help" variant="secondary" size="sm">
            {t('help.clearSearch')}
          </Button>
        )}
      </form>

      <CategoryFilterBar activeCategory={activeCategory} query={query} />

      {results !== null ? (
        results.length === 0 ? (
          <Empty title={t('help.noResults')}>
            <a href="/help" class="text-link hover:text-link-hover">
              {t('help.clearSearch')}
            </a>
          </Empty>
        ) : (
          <>
            <p class="mb-3 text-note text-ink-muted">{t('help.resultsFor', { query })}</p>
            <ul class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {results.map((g) => (
                <GuideCard guide={g} />
              ))}
            </ul>
          </>
        )
      ) : (
        visibleCategories.map((cat) => {
          const guides = guidesInCategory(cat);
          if (guides.length === 0) return null;
          return (
            <section class="mb-6">
              <div class="mb-3 flex items-center justify-between gap-2">
                <h2 class="text-section text-ink">{t(CATEGORY_LABEL[cat])}</h2>
                <span class="text-meta text-ink-faint tabular-nums">
                  {t('help.meta.steps', { n: guides.reduce((sum, g) => sum + g.steps.length, 0) })}
                </span>
              </div>
              <ul class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {guides.map((g) => (
                  <GuideCard guide={g} />
                ))}
              </ul>
            </section>
          );
        })
      )}
    </Layout>
  );
};

const CHAPTER_SEEK_SCRIPT = `
document.addEventListener('click', function(e) {
  var btn = e.target && e.target.closest ? e.target.closest('[data-seek-seconds]') : null;
  if (!btn) return;
  var sec = Number(btn.getAttribute('data-seek-seconds') || '0');
  var video = document.getElementById('guide-walkthrough-video');
  if (video && typeof video.currentTime === 'number') {
    video.currentTime = sec;
    if (typeof video.play === 'function') video.play().catch(function(){});
    video.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
});
`;

export const GuidePage: FC<{ guide: Guide }> = ({ guide }) => {
  const relatedGuides = guide.relatedIds
    .map((id) => guideById(id))
    .filter((g): g is Guide => Boolean(g));

  return (
    <Layout title={guide.title} titleIsData active="help">
      <PageHeader
        title={guide.title}
        titleIsData
        back={{ href: '/help', label: t('help.backToHelp') }}
        meta={
          <span class="inline-flex flex-wrap items-center gap-2">
            <GuideKindBadge kind={guide.kind} />
            <span>{t('help.meta.minutes', { n: guide.durationMinutes })}</span>
            <span aria-hidden="true">·</span>
            <span>{t('help.meta.steps', { n: guide.steps.length })}</span>
          </span>
        }
        actions={guide.screen ? <Button href={guide.screen} size="sm">{t('help.openScreen')}</Button> : undefined}
      >
        <Prose>{guide.summary}</Prose>
      </PageHeader>

      {/* Objectives & Prerequisites */}
      <div class="mb-5 grid gap-4 lg:grid-cols-2">
        <Card>
          <div class="mb-2.5 flex items-center gap-2">
            <Icon name="target" size={16} class="text-accent-strong shrink-0" />
            <h2 class="text-section text-ink">{t('help.section.objectives')}</h2>
          </div>
          <ProseBlock>
            <ul class="space-y-2 text-sm text-ink">
              {guide.objectives.map((obj) => (
                <li class="flex items-start gap-2">
                  <Icon name="circle-check" size={16} class="mt-0.5 shrink-0 text-ok" />
                  <span>{obj}</span>
                </li>
              ))}
            </ul>
          </ProseBlock>
        </Card>

        <Card>
          <div class="mb-2.5 flex items-center gap-2">
            <Icon name="info" size={16} class="text-accent-strong shrink-0" />
            <h2 class="text-section text-ink">{t('help.section.prerequisites')}</h2>
          </div>
          <ProseBlock>
            <ul class="space-y-2 text-sm text-ink">
              {guide.prerequisites.map((pre) => (
                <li class="flex items-start gap-2">
                  <Icon name="arrow-right" size={16} class="mt-0.5 shrink-0 text-ink-faint" />
                  <span>{pre}</span>
                </li>
              ))}
            </ul>
          </ProseBlock>
        </Card>
      </div>

      {/* 1080p Narrated Video Walkthrough + WebVTT Subtitles + Interactive Chapters */}
      {guide.video && hasMedia(guide.video.src) && (
        <Card class="mb-5">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Icon name="play" size={16} class="text-accent-strong shrink-0" />
              <h2 class="text-section text-ink">{t('help.section.video')}</h2>
            </div>
            <span class="text-note text-ink-muted tabular-nums">
              {t('help.meta.video')} · <span translate="no">{formatDurationMmSs(guide.video.durationSeconds)}</span>
            </span>
          </div>
          <ProseBlock>
            <video
              id="guide-walkthrough-video"
              controls
              preload="metadata"
              playsinline
              poster={guide.video.poster}
              class="w-full rounded-md border border-line bg-surface-overlay"
              aria-label={guide.title}
              translate="no"
            >
              <source src={guide.video.src} type="video/webm" />
              <track
                kind="captions"
                src={guide.video.captions}
                srclang="en"
                label="English"
                default
              />
            </video>
          </ProseBlock>
          {guide.video.chapters.length > 0 && (
            <div class="mt-3 border-t border-line pt-3">
              <div class="mb-2 text-meta font-medium uppercase tracking-wider text-ink-faint">
                {t('help.section.chapters')}
              </div>
              <ProseBlock class="flex flex-wrap gap-2">
                {guide.video.chapters.map((ch) => (
                  <button
                    type="button"
                    data-seek-seconds={String(ch.seconds)}
                    class="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface-overlay px-2.5 py-1 text-note text-ink transition-colors duration-150 hover:border-accent-strong hover:text-accent-strong cursor-pointer"
                  >
                    <span class="font-mono font-semibold text-accent-strong tabular-nums">{ch.time}</span>
                    <span>{ch.label}</span>
                  </button>
                ))}
              </ProseBlock>
            </div>
          )}
          {raw(`<script>${CHAPTER_SEEK_SCRIPT}</script>`)}
        </Card>
      )}

      {/* Detailed Step-by-Step Walkthrough */}
      <Card class="mb-5">
        <div class="mb-4 flex items-center justify-between gap-2">
          <h2 class="text-section text-ink">{t('help.section.steps')}</h2>
          <span class="text-note text-ink-muted tabular-nums">
            {t('help.meta.steps', { n: guide.steps.length })}
          </span>
        </div>
        <ol class="space-y-6">
          {guide.steps.map((step, i) => (
            <li class="flex gap-3 border-b border-line pb-6 last:border-b-0 last:pb-0">
              <span
                class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-overlay text-note font-medium text-ink-muted tabular-nums"
                translate="no"
              >
                {i + 1}
              </span>
              <div class="min-w-0 flex-1 space-y-2">
                <ProseBlock class="space-y-1.5">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <h3 class="text-entity text-ink">{step.title}</h3>
                    <span class="rounded border border-line bg-surface-overlay px-2 py-0.5 font-mono text-meta text-ink-muted">
                      {step.uiPath}
                    </span>
                  </div>
                  <p class="text-sm text-ink">{step.text}</p>
                  <p class="text-note leading-5 text-ink-muted">{step.detail}</p>
                  {step.highlight && (
                    <p class="inline-flex items-center gap-1.5 rounded bg-surface-overlay px-2 py-0.5 text-meta text-accent-strong">
                      <Icon name="target" size={14} />
                      <span>Focus: {step.highlight}</span>
                    </p>
                  )}
                </ProseBlock>

                {step.href && (
                  <div>
                    <a
                      href={step.href}
                      class="inline-flex items-center gap-1 text-note font-medium text-link hover:text-link-hover"
                    >
                      <Prose>{step.hrefLabel ?? step.href}</Prose>{' '}
                      <span aria-hidden="true" class="rtl:hidden">→</span>
                    </a>
                  </div>
                )}

                {step.image && hasMedia(step.image) && (
                  <ProseBlock class="mt-2">
                    <figure class="overflow-hidden rounded-md border border-line bg-surface-overlay">
                      <img
                        src={step.image}
                        alt={step.imageCaption ?? step.title}
                        translate="no"
                        loading="lazy"
                        class="w-full block"
                      />
                      {step.imageCaption && (
                        <figcaption class="border-t border-line bg-surface-raised px-3 py-1.5 text-meta text-ink-muted">
                          {step.imageCaption}
                        </figcaption>
                      )}
                    </figure>
                  </ProseBlock>
                )}
              </div>
            </li>
          ))}
        </ol>
      </Card>

      {/* Primary Guide Screenshot (if not already rendered in steps) */}
      {guide.image && hasMedia(guide.image) && !guide.steps.some((s) => s.image === guide.image) && (
        <Card class="mb-5">
          <ProseBlock>
            <img
              src={guide.image}
              alt={guide.title}
              translate="no"
              loading="lazy"
              class="w-full rounded-md border border-line"
            />
          </ProseBlock>
        </Card>
      )}

      {/* Practical Example */}
      <Card class="mb-5">
        <div class="mb-3 flex items-center gap-2">
          <Icon name="layers" size={16} class="text-accent-strong shrink-0" />
          <h2 class="text-section text-ink">{t('help.section.example')}</h2>
        </div>
        <ProseBlock class="space-y-3">
          <div class="text-entity text-ink">{guide.example.title}</div>
          <div class="grid gap-3 md:grid-cols-3">
            <div class="rounded-md border border-line bg-surface-overlay p-3">
              <div class="mb-1 text-meta font-semibold uppercase tracking-wider text-ink-faint">
                {t('help.section.exampleScenario')}
              </div>
              <p class="text-note leading-5 text-ink">{guide.example.scenario}</p>
            </div>
            <div class="rounded-md border border-line bg-surface-overlay p-3">
              <div class="mb-1 text-meta font-semibold uppercase tracking-wider text-ink-faint">
                {t('help.section.exampleInput')}
              </div>
              <p class="text-note leading-5 text-ink">{guide.example.input}</p>
            </div>
            <div class="rounded-md border border-ok/25 bg-ok/5 p-3">
              <div class="mb-1 text-meta font-semibold uppercase tracking-wider text-ok">
                {t('help.section.exampleOutcome')}
              </div>
              <p class="text-note leading-5 text-ink">{guide.example.outcome}</p>
            </div>
          </div>
        </ProseBlock>
      </Card>

      {/* Expected Results & Tips */}
      <div class="mb-5 grid gap-4 lg:grid-cols-2">
        <Card>
          <div class="mb-2.5 flex items-center gap-2">
            <Icon name="circle-check" size={16} class="text-ok shrink-0" />
            <h2 class="text-section text-ink">{t('help.section.expected')}</h2>
          </div>
          <ProseBlock>
            <ul class="space-y-2 text-note leading-5 text-ink">
              {guide.expectedResults.map((res) => (
                <li class="flex items-start gap-2">
                  <Icon name="circle-check" size={14} class="mt-0.5 shrink-0 text-ok" />
                  <span>{res}</span>
                </li>
              ))}
            </ul>
          </ProseBlock>
        </Card>

        <Card>
          <div class="mb-2.5 flex items-center gap-2">
            <Icon name="activity" size={16} class="text-accent-strong shrink-0" />
            <h2 class="text-section text-ink">{t('help.section.tips')}</h2>
          </div>
          <ProseBlock>
            <ul class="space-y-2 text-note leading-5 text-ink">
              {guide.tips.map((tip) => (
                <li class="flex items-start gap-2">
                  <Icon name="arrow-right" size={14} class="mt-0.5 shrink-0 text-accent-strong" />
                  <span>{tip}</span>
                </li>
              ))}
            </ul>
          </ProseBlock>
        </Card>
      </div>

      {/* Common Mistakes & Troubleshooting */}
      <Card class="mb-5">
        <div class="mb-3 flex items-center gap-2">
          <Icon name="triangle-alert" size={16} class="text-warn shrink-0" />
          <h2 class="text-section text-ink">{t('help.section.troubleshooting')}</h2>
        </div>
        <ProseBlock class="divide-y divide-line">
          {guide.troubleshooting.map((item) => (
            <div class="py-3 first:pt-0 last:pb-0">
              <div class="text-note font-semibold text-ink">{item.mistake}</div>
              <div class="mt-1 text-note leading-5 text-ink-muted">{item.fix}</div>
            </div>
          ))}
        </ProseBlock>
      </Card>

      {/* Related Guides */}
      {relatedGuides.length > 0 && (
        <section class="mb-6">
          <h2 class="mb-3 text-section text-ink">{t('help.section.related')}</h2>
          <ul class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {relatedGuides.map((rel) => (
              <GuideCard guide={rel} />
            ))}
          </ul>
        </section>
      )}
    </Layout>
  );
};
