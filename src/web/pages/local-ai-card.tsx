/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { t } from '../../i18n/t';
import type { LocalSetupView } from '../../local-ai/store';
import { gigabytes } from '../../local-ai/setup';
import { runLine } from '../local-ai-words';
import { ActionForm, Button, ConfirmAction, Hint, Notice } from '../ui';

/*
 * The guided local set-up's card (ADR 1072), at the head of the AI tab:
 * install Ollama from its own page, download a model only after the size is
 * confirmed, watch it arrive, and see it ready. No address, port or command
 * appears here; the engine's own card below keeps them for whoever wants them.
 */

const CHECK_AGAIN = '/settings?tab=ai#local-ai';

const CloudInstead: FC = () => (
  <Hint>
    <a href="#engines" class="underline underline-offset-2">
      {t('localAi.cloudInstead')}
    </a>
  </Hint>
);

const CheckAgain: FC = () => (
  <Button href={CHECK_AGAIN} variant="secondary">
    {t('localAi.checkAgain')}
  </Button>
);

const Model: FC<{ name: string }> = ({ name }) => (
  <bdi translate="no" dir="ltr">
    {name}
  </bdi>
);

export const LocalAiSetup: FC<{ view: LocalSetupView }> = ({ view }) => {
  const { run, preflight } = view;

  if (run && (run.phase === 'pulling' || run.phase === 'verifying')) {
    return (
      <div data-local-ai-run class="space-y-3">
        <p class="text-sm">
          {t(run.phase === 'verifying' ? 'localAi.preparingModel' : 'localAi.downloadingModel')} <Model name={run.model} />
        </p>
        <progress class="h-2 w-full" max={100} {...(run.percent !== null ? { value: run.percent } : {})} aria-label={t('localAi.progressLabel')} />
        <p data-local-ai-line role="status" aria-live="polite" class="text-note text-ink-muted">
          {runLine(run)}
        </p>
        <ActionForm action="/settings/ai/local-setup/cancel">
          <Button variant="secondary" size="sm">
            {t('ui.cancel')}
          </Button>
        </ActionForm>
        <script type="module" dangerouslySetInnerHTML={{ __html: "import { init } from '/static/local-ai-setup.mjs'; init(document);" }} />
      </div>
    );
  }

  if (run && (run.phase === 'failed' || run.phase === 'cancelled')) {
    const retry = view.state === 'hasModel' && view.existing === run.model ? '/settings/ai/local-setup/use' : '/settings/ai/local-setup/start';
    return (
      <div class="space-y-3">
        <Notice tone={run.phase === 'failed' ? 'danger' : 'warn'} role={run.phase === 'failed' ? 'alert' : 'status'}>
          {runLine(run)}
        </Notice>
        <div class="flex flex-wrap gap-2">
          <ActionForm action={retry} hidden={{ model: run.model }} once>
            <Button>{t('localAi.tryAgain')}</Button>
          </ActionForm>
          <ActionForm action="/settings/ai/local-setup/dismiss">
            <Button variant="secondary">{t('localAi.close')}</Button>
          </ActionForm>
        </div>
        <CloudInstead />
      </div>
    );
  }

  if (view.state === 'ready' || run?.phase === 'ready') {
    return (
      <Notice tone="ok" role="status">
        {t('localAi.ready')}
      </Notice>
    );
  }

  if (view.state === 'absent') {
    return (
      <div class="space-y-3">
        <p class="text-sm">{t('localAi.absent.body')}</p>
        <div class="flex flex-wrap gap-2">
          <Button href={view.downloadPage} target="_blank" rel="noopener noreferrer">
            {t('localAi.absent.install')}
          </Button>
          <CheckAgain />
        </div>
        <Hint>{t('localAi.absent.hint')}</Hint>
        <CloudInstead />
      </div>
    );
  }

  if (view.state === 'stopped') {
    return (
      <div class="space-y-3">
        <p class="text-sm">{t('localAi.stopped.body')}</p>
        <CheckAgain />
        <CloudInstead />
      </div>
    );
  }

  if (view.state === 'hasModel' && view.existing) {
    return (
      <div class="space-y-3">
        <p class="text-sm">
          {t('localAi.hasModel.body')} <Model name={view.existing} />
        </p>
        <ActionForm action="/settings/ai/local-setup/use" hidden={{ model: view.existing }} once>
          <Button>{t('localAi.hasModel.use')}</Button>
        </ActionForm>
        <CloudInstead />
      </div>
    );
  }

  // noModel: Ollama answers and holds nothing the card can use.
  const size = gigabytes(preflight.downloadBytes);
  const needed = gigabytes(preflight.neededBytes);
  const blocked = preflight.blockers.length > 0;
  return (
    <div class="space-y-3">
      <p class="text-sm">{t('localAi.noModel.body')}</p>
      <ul class="list-disc space-y-1 ps-5 text-note">
        <li>
          {t('localAi.fact.model')} <Model name={preflight.model} />
        </li>
        <li>{t('localAi.fact.download', { size })}</li>
        <li>
          {view.freeDiskBytes === null
            ? t('localAi.fact.diskUnknown', { needed })
            : t('localAi.fact.disk', { needed, free: gigabytes(view.freeDiskBytes) })}
        </li>
        {view.ramGb !== null && <li>{t('localAi.fact.memory', { ram: Math.round(view.ramGb) })}</li>}
      </ul>
      {preflight.blockers.includes('disk') && <Notice tone="danger">{t('localAi.fail.disk')}</Notice>}
      {preflight.blockers.includes('platform') && <Notice tone="danger">{t('localAi.flash.platform')}</Notice>}
      {preflight.warnings.includes('slow') && <Notice tone="warn">{t('localAi.warn.slow')}</Notice>}
      {preflight.warnings.includes('smallWindow') && <Hint>{t('localAi.warn.smallWindow')}</Hint>}
      <ConfirmAction
        action="/settings/ai/local-setup/start"
        hidden={{ model: preflight.model }}
        label={t('localAi.noModel.download')}
        yes={t('localAi.noModel.confirmYes')}
        confirm={t('localAi.noModel.confirm', { size, needed })}
        variant="primary"
        size="md"
        disabled={blocked}
      />
      <CloudInstead />
    </div>
  );
};
