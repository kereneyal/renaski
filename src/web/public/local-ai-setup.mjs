// The guided local set-up's progress (ADR 1072): while a download runs, ask
// the dashboard for its state and draw it in place; when it has ended, load
// the page again so the card shows what is true now. Words come from the
// server, in the reader's language. Without a script the card's own
// "Check again" link does the same by hand.

const POLL_MS = 1500;

/** Whether a state answer means the run is still going. */
export function stillRunning(state) {
  return state?.phase === 'pulling' || state?.phase === 'verifying';
}

/** The value for the <progress> element: a number, or null for "size not known yet". */
export function barValue(state) {
  return typeof state?.percent === 'number' && Number.isFinite(state.percent) ? Math.max(0, Math.min(100, state.percent)) : null;
}

export function init(root, { fetchState = () => fetch('/settings/ai/local-setup/state', { headers: { accept: 'application/json' } }).then((r) => r.json()), reload = () => location.reload(), schedule = (fn) => setTimeout(fn, POLL_MS) } = {}) {
  const card = root.querySelector('[data-local-ai-run]');
  if (!card) return;
  const bar = card.querySelector('progress');
  const line = card.querySelector('[data-local-ai-line]');
  const tick = async () => {
    let state;
    try {
      state = await fetchState();
    } catch {
      schedule(tick);
      return;
    }
    if (!stillRunning(state)) {
      reload();
      return;
    }
    const value = barValue(state);
    if (bar) {
      if (value === null) bar.removeAttribute('value');
      else bar.value = value;
    }
    if (line && state.line) line.textContent = state.line;
    schedule(tick);
  };
  schedule(tick);
}
