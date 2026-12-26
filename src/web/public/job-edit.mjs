/*
 * "Edit job details" (ADR 1076): a warning before an unsaved correction is
 * lost. The form's values are read once when the page is drawn; leaving the
 * page with different ones asks the browser's own "leave this page?", and
 * Save, Restore or Cancel pressed on purpose never asks. Dependency-free; the
 * pure part is tested from src/web/job-edit.test.ts through import().
 */

/** The form's values as one comparable string: field names and values, in order. */
export function formSnapshot(entries) {
  return entries
    .filter(([name]) => name !== 'base' && name !== 'recalc' && name !== 'confirm')
    .map(([name, value]) => `${name}=${typeof value === 'string' ? value : ''}`)
    .join('\n');
}

/** True when the form no longer reads as it did when drawn. */
export function isDirty(initial, current) {
  return initial !== current;
}

/** Wire the warning onto the form; nothing happens without a form. */
export function guardUnsaved(form) {
  if (!form) return;
  const read = () => formSnapshot([...new FormData(form).entries()]);
  const initial = read();
  let leaving = false;
  form.addEventListener('submit', () => {
    leaving = true;
  });
  const cancel = form.querySelector('[data-cancel]');
  if (cancel) {
    cancel.addEventListener('click', (event) => {
      if (isDirty(initial, read()) && !window.confirm(cancel.dataset.confirm || '')) event.preventDefault();
      else leaving = true;
    });
  }
  window.addEventListener('beforeunload', (event) => {
    if (leaving || !isDirty(initial, read())) return;
    event.preventDefault();
    event.returnValue = '';
  });
}
