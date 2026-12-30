// The assistant's conversation in the browser (ADR 1084). Each question is
// posted to /assistant and its answer appended; the exchanges and the context
// are kept in this tab's sessionStorage only — closing the tab or pressing
// Clear forgets them, and nothing of the conversation is stored on the
// server. Without this script every form posts and the page shows the last
// exchange. Pure helpers are exported for src/web/assistant-page.test.ts.

const STORE = 'renaski-assistant';
/** The most exchanges a tab keeps: older ones are dropped first. */
export const MAX_KEPT = 30;

/** The stored conversation, or an empty one when nothing (or something unreadable) is stored. */
export function readStore(raw) {
  try {
    const data = JSON.parse(raw ?? '');
    if (!data || !Array.isArray(data.items) || typeof data.context !== 'string') return { items: [], context: '' };
    return { items: data.items.filter((s) => typeof s === 'string').slice(-MAX_KEPT), context: data.context };
  } catch {
    return { items: [], context: '' };
  }
}

/** The conversation with one more exchange, the oldest dropped past MAX_KEPT. */
export function withExchange(store, html, context) {
  return { items: [...store.items, html].slice(-MAX_KEPT), context };
}

function save(store) {
  try {
    sessionStorage.setItem(STORE, JSON.stringify(store));
  } catch {
    // A full or disabled storage: the conversation still shows, it is only not kept.
  }
}

function wire() {
  const log = document.querySelector('[data-assistant-log]');
  const main = document.querySelector('[data-assistant-main]');
  if (!log || !main) return;
  const status = main.querySelector('[data-assistant-status]');
  const contextField = main.querySelector('[data-assistant-context]');
  const textarea = main.querySelector('textarea');
  let store = readStore(sessionStorage.getItem(STORE));

  // A page that already answered (a form posted without the script) starts the stored conversation with it.
  const served = log.innerHTML.trim();
  if (served) {
    store = withExchange(store, served, contextField?.value ?? '');
    save(store);
  }
  log.innerHTML = store.items.join('');
  if (contextField && store.context) contextField.value = store.context;

  document.querySelector('[data-assistant-clear]')?.addEventListener('click', () => {
    sessionStorage.removeItem(STORE);
  });

  textarea?.addEventListener('keydown', (e) => {
    // Enter asks, Shift+Enter makes a new line.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      main.requestSubmit();
    }
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-assistant-form')) return;
    e.preventDefault();
    const body = new FormData(form);
    // A question typed in the box, an example or a pick: the latest context goes with all of them.
    if (form !== main && contextField) {
      if (!body.has('context')) body.set('context', contextField.value);
      const job = main.querySelector('input[name="job"]');
      if (job && !body.has('job')) body.set('job', job.value);
    }
    if (status) status.textContent = main.dataset.asking ?? '';
    form.querySelectorAll('button').forEach((b) => (b.disabled = true));
    try {
      const res = await fetch('/assistant', { method: 'POST', body: new URLSearchParams(body), headers: { Accept: 'application/json' } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.html !== 'string') {
        if (status) status.textContent = data.error === 'empty' ? (main.dataset.empty ?? '') : (main.dataset.failed ?? '');
        return;
      }
      const context = JSON.stringify(data.context ?? {});
      if (contextField) contextField.value = context;
      store = withExchange(store, data.html, context);
      save(store);
      log.insertAdjacentHTML('beforeend', data.html);
      log.lastElementChild?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      if (form === main && textarea) textarea.value = '';
      if (status) status.textContent = '';
      textarea?.focus();
    } catch {
      if (status) status.textContent = main.dataset.failed ?? '';
    } finally {
      form.querySelectorAll('button').forEach((b) => (b.disabled = false));
    }
  });
}

if (typeof document !== 'undefined') wire();
