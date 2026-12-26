/*
 * The job title catalog in the search editor (pages/title-picker.tsx). The
 * page already works with no script — every catalog title is a checkbox
 * inside its field's <details> — and this module adds, on top of it:
 *   - the search over the catalog (titles, variations, fields; English and
 *     Hebrew), which opens the fields that hold a match;
 *   - the chips of the titles picked, live, with their count and Clear all;
 *   - suggestions from the catalog under "Your own titles": picking one ticks
 *     the catalog title instead of typing a free-text one.
 * Dependency-free; the pure parts are tested from src/web/title-picker.test.ts.
 */
import { t } from './i18n.mjs';

/** How many suggestions show at once under the own-title input. */
export const SUGGESTION_LIMIT = 8;

/** Text as the search compares it: accents and Hebrew points dropped, the Hebrew quote marks as ASCII, punctuation as a space. */
export function normalizeQuery(text) {
  return String(text)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[\u05F4\u201C\u201D]/gu, '"')
    .replace(/[\u05F3\u2018\u2019]/gu, "'")
    .toLowerCase()
    .replace(/[.,;|()/\-–—_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Whether a row's search text holds the query; an empty query holds nothing. */
export function rowMatches(query, haystack) {
  const q = normalizeQuery(query);
  return q.length > 0 && normalizeQuery(haystack).includes(q);
}

/**
 * The rows a query finds, best first: a title that starts with it, then a
 * variation or field that does, then any that contains it. `rows` are
 * `{ id, label, search }`.
 */
export function rankRows(query, rows, limit = SUGGESTION_LIMIT) {
  const q = normalizeQuery(query);
  if (q.length === 0) return [];
  const ranked = [];
  for (const row of rows) {
    const label = normalizeQuery(row.label);
    const search = normalizeQuery(row.search);
    let rank = null;
    if (label.startsWith(q)) rank = 0;
    else if (search.split(' | ').some((part) => normalizeQuery(part).startsWith(q))) rank = 1;
    else if (search.includes(q)) rank = 2;
    if (rank !== null) ranked.push({ row, rank });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.row.label.localeCompare(b.row.label));
  return ranked.slice(0, limit).map((r) => r.row);
}

/** Wire every `[data-title-picker]` on the page. */
export function mountTitlePickers(doc = document) {
  for (const host of doc.querySelectorAll('[data-title-picker]')) mount(host, doc);
}

function mount(host, doc) {
  const boxes = [...host.querySelectorAll('input[name="titleIds"]')];
  const rows = [...host.querySelectorAll('[data-title-row]')];
  const families = [...host.querySelectorAll('[data-title-family]')];
  const chips = host.querySelector('[data-title-chips]');
  const count = host.querySelector('[data-title-count]');
  const clear = host.querySelector('[data-title-clear]');
  const search = host.querySelector('[data-title-search]');
  const empty = host.querySelector('[data-title-empty]');
  const byId = new Map(boxes.map((b) => [b.value, b]));
  const label = (id) => host.querySelector(`[data-title-id="${CSS.escape(id)}"]`)?.dataset.label ?? id;

  const renderChips = () => {
    const picked = boxes.filter((b) => b.checked);
    chips.replaceChildren(
      ...picked.map((box) => {
        const li = doc.createElement('li');
        li.className = 'inline-flex items-center gap-1 rounded-md bg-surface-selected px-2 py-0.5 text-note text-ink ring-1 ring-inset ring-accent/30';
        const text = doc.createElement('span');
        text.translate = false;
        text.dir = 'auto';
        text.textContent = label(box.value);
        const del = doc.createElement('button');
        del.type = 'button';
        del.className = 'grid h-4 w-4 cursor-pointer place-items-center rounded text-ink-faint hover:bg-line hover:text-ink';
        del.setAttribute('aria-label', t('browser.titles.remove', { title: label(box.value) }));
        del.textContent = '\u00d7';
        del.addEventListener('click', () => {
          box.checked = false;
          box.dispatchEvent(new Event('change', { bubbles: true }));
          (chips.querySelector('button') ?? search ?? host).focus();
        });
        li.append(text, del);
        return li;
      }),
    );
    if (count) count.textContent = t('browser.titles.picked', { n: picked.length });
    if (clear) clear.hidden = picked.length === 0;
  };

  for (const box of boxes) box.addEventListener('change', renderChips);
  clear?.addEventListener('click', () => {
    for (const box of boxes) {
      if (!box.checked) continue;
      box.checked = false;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });

  if (search) {
    search.hidden = false;
    search.addEventListener('input', () => {
      const q = search.value;
      let any = false;
      for (const family of families) {
        let inFamily = 0;
        for (const row of family.querySelectorAll('[data-title-row]')) {
          const hit = q.trim() === '' || rowMatches(q, row.dataset.search ?? '');
          row.hidden = !hit;
          if (hit) inFamily++;
        }
        family.hidden = inFamily === 0;
        if (q.trim() !== '') family.open = inFamily > 0;
        if (inFamily > 0) any = true;
      }
      if (q.trim() === '') for (const family of families) family.open = false;
      if (empty) empty.hidden = any;
    });
    // Enter in the search must not submit the whole search form.
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') e.preventDefault();
    });
  }

  const own = host.querySelector('[data-picker="titles"] input[type="text"]');
  if (own) suggest(own, rows.map((r) => ({ id: r.dataset.titleId, label: r.dataset.label ?? '', search: r.dataset.search ?? '' })), byId, doc);
  renderChips();
}

/** Suggestions under the own-title chip input: picking one ticks the catalog title. */
function suggest(input, catalog, byId, doc) {
  const wrap = input.closest('[data-picker="titles"]');
  const list = doc.createElement('ul');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', t('browser.titles.suggestions'));
  list.id = `title-suggestions-${Math.random().toString(36).slice(2, 7)}`;
  list.className = 'absolute z-20 mt-1 max-h-64 w-80 max-w-full overflow-auto rounded-md border border-line-strong bg-surface-raised p-1 shadow-md';
  list.hidden = true;
  wrap.style.position = 'relative';
  wrap.appendChild(list);
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', list.id);
  let results = [];
  let active = -1;

  const close = () => {
    list.hidden = true;
    list.replaceChildren();
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    results = [];
    active = -1;
  };
  const pick = (row) => {
    const box = byId.get(row.id);
    if (box && !box.checked) {
      box.checked = true;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }
    input.value = '';
    close();
  };
  const render = () => {
    list.replaceChildren(
      ...results.map((row, i) => {
        const li = doc.createElement('li');
        li.id = `${list.id}-${i}`;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(i === active));
        li.translate = false;
        li.dir = 'auto';
        li.className = `cursor-pointer rounded px-2 py-1 text-note ${i === active ? 'bg-accent/10 text-accent-strong' : 'text-ink hover:bg-surface-overlay'}`;
        li.textContent = row.label;
        li.addEventListener('mousedown', (e) => {
          e.preventDefault();
          pick(row);
        });
        return li;
      }),
    );
    list.hidden = results.length === 0;
    input.setAttribute('aria-expanded', String(results.length > 0));
    if (active >= 0) input.setAttribute('aria-activedescendant', `${list.id}-${active}`);
    else input.removeAttribute('aria-activedescendant');
  };

  input.addEventListener('input', () => {
    results = rankRows(input.value, catalog);
    active = -1;
    render();
  });
  // Capture: runs before the chip editor's own Enter, so a chosen suggestion ticks the title instead of making a free-text chip.
  input.addEventListener(
    'keydown',
    (e) => {
      if (list.hidden) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        active = (active + 1) % results.length;
        render();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        active = (active - 1 + results.length) % results.length;
        render();
      } else if (e.key === 'Escape') {
        close();
      } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        pick(results[active]);
      }
    },
    { capture: true },
  );
  input.addEventListener('blur', () => setTimeout(close, 0));
}
