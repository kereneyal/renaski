/*
 * Drag-and-drop for the /applications board. Served as a static ES module;
 * the page boots it with initBoard(document). A drop POSTs to the same
 * stage-only endpoint the per-card form uses, then reloads so counts,
 * Closed panel and funnel stats re-render from the server. The form stays
 * in the DOM as the keyboard / no-JS path (collapsed until the card has
 * hover or focus — CSS keyed off body[data-dnd]). Importing this file
 * under node:test touches no DOM.
 */

import { t } from './i18n.mjs';

/** The request for one move, or null when there is nothing to do. */
export function planMove(jobId, fromStage, toStage) {
  if (!jobId || !toStage || fromStage === toStage) return null;
  return {
    action: `/jobs/${encodeURIComponent(jobId)}/stage`,
    body: `toStage=${encodeURIComponent(toStage)}`,
  };
}

// Full literal class names — the Tailwind CDN JIT compiles what it sees.
const HIGHLIGHT = ['ring-2', 'ring-accent/40', 'bg-accent/5'];
const DRAGGING = 'opacity-50';

async function submitMove(plan) {
  try {
    const res = await fetch(plan.action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: plan.body,
    });
    return res.ok;
  } catch {
    return false;
  }
}

function clearHighlights(doc) {
  for (const el of doc.querySelectorAll('[data-drop-stage]')) {
    el.classList.remove(...HIGHLIGHT);
  }
}

function showMoveError(doc) {
  doc.getElementById('move-error')?.remove();
  const div = doc.createElement('div');
  div.id = 'move-error';
  div.setAttribute('role', 'alert');
  div.className =
    'mb-4 rounded-lg border border-danger/30 bg-danger/5 px-4 py-2.5 text-sm text-danger';
  div.textContent = t('browser.board.moveFailed');
  doc.getElementById('main')?.firstElementChild?.prepend(div);
}

/** Wire cards and columns; returns how many cards became draggable. */
export function initBoard(doc) {
  const cards = [...doc.querySelectorAll('li[data-job-id]')];
  const targets = [...doc.querySelectorAll('[data-drop-stage]')];
  if (cards.length === 0 || targets.length === 0) return 0;

  doc.body.setAttribute('data-dnd', '');
  let dragged = null; // { li, jobId, fromStage }

  for (const li of cards) {
    li.setAttribute('draggable', 'true');
    // The card link would otherwise start a native URL drag.
    li.querySelector('a')?.setAttribute('draggable', 'false');
    li.addEventListener('dragstart', (e) => {
      dragged = { li, jobId: li.dataset.jobId, fromStage: li.dataset.stage };
      li.classList.add(DRAGGING);
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', li.dataset.jobId);
      }
    });
    li.addEventListener('dragend', () => {
      li.classList.remove(DRAGGING);
      dragged = null;
      clearHighlights(doc);
    });
  }

  // Dragging over the collapsed Closed panel opens it, so a card can be
  // dropped straight onto Rejected / Ghosted.
  doc.getElementById('closed')?.addEventListener('dragenter', function open() {
    this.open = true;
  });

  for (const target of targets) {
    target.addEventListener('dragover', (e) => {
      if (!dragged || dragged.fromStage === target.dataset.dropStage) return;
      e.preventDefault(); // this is what allows the drop
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      target.classList.add(...HIGHLIGHT);
    });
    target.addEventListener('dragleave', (e) => {
      if (!target.contains(e.relatedTarget)) target.classList.remove(...HIGHLIGHT);
    });
    target.addEventListener('drop', (e) => {
      e.preventDefault();
      clearHighlights(doc);
      if (!dragged) return;
      const { li, jobId, fromStage } = dragged;
      const plan = planMove(jobId, fromStage, target.dataset.dropStage);
      if (!plan) return;
      // Optimistic: the card lands in the column right away; the reload
      // (or the revert on failure) restores the server's truth.
      const origin = { parent: li.parentElement, next: li.nextElementSibling };
      (target.querySelector('ul') ?? target).appendChild(li);
      li.classList.remove(DRAGGING);
      submitMove(plan).then((ok) => {
        if (ok) {
          doc.defaultView.location.reload();
        } else {
          origin.parent.insertBefore(li, origin.next);
          showMoveError(doc);
        }
      });
    });
  }
  return cards.length;
}

/*
 * Jobs board (/board) multi-select and bulk actions.
 */

export function selectionCountText(n) {
  return n === 1 ? '1 selected' : `${n} selected`;
}

export function dismissConfirmMessage(count) {
  return count === 1
    ? 'Dismiss 1 selected job? It will be moved to Dismissed.'
    : `Dismiss ${count} selected jobs? They will be moved to Dismissed.`;
}

export function initJobsBoardBulk() {
  const form = document.getElementById('board-bulk-form');
  if (!form) return;

  const selectAll = document.getElementById('board-select-all');
  const countSpan = document.getElementById('board-selection-count');
  const clearBtn = document.getElementById('board-clear-selection');
  const saveBtn = document.getElementById('board-bulk-save');
  const dismissBtn = document.getElementById('board-bulk-dismiss');

  const getBoxes = () => [...document.querySelectorAll('.board-card-checkbox')];

  const update = () => {
    const boxes = getBoxes();
    const checked = boxes.filter((b) => b.checked);
    const n = checked.length;

    if (countSpan) {
      countSpan.textContent = selectionCountText(n);
    }
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', n === 0);
    }
    if (saveBtn) {
      saveBtn.disabled = n === 0;
    }
    if (dismissBtn) {
      dismissBtn.disabled = n === 0;
    }
    if (selectAll) {
      selectAll.checked = n > 0 && n === boxes.length;
      selectAll.indeterminate = n > 0 && n < boxes.length;
    }

    // Update column toggles if present
    for (const btn of document.querySelectorAll('[data-column-status]')) {
      const colStatus = btn.dataset.columnStatus;
      const colBoxes = boxes.filter((b) => b.dataset.status === colStatus);
      const colChecked = colBoxes.filter((b) => b.checked);
      if (colBoxes.length > 0) {
        btn.textContent = colChecked.length === colBoxes.length ? 'Deselect all' : 'Select all';
      }
    }
  };

  if (selectAll) {
    selectAll.addEventListener('change', () => {
      for (const box of getBoxes()) {
        box.checked = selectAll.checked;
      }
      update();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      for (const box of getBoxes()) {
        box.checked = false;
      }
      update();
    });
  }

  // Column header selection toggles
  document.addEventListener('click', (e) => {
    const target = e.target;
    if (target && target.matches && target.matches('[data-column-status]')) {
      const colStatus = target.dataset.columnStatus;
      const colBoxes = getBoxes().filter((b) => b.dataset.status === colStatus);
      const anyUnchecked = colBoxes.some((b) => !b.checked);
      for (const b of colBoxes) {
        b.checked = anyUnchecked;
      }
      update();
    }
  });

  document.addEventListener('change', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('board-card-checkbox')) {
      update();
    }
  });

  form.addEventListener('submit', (e) => {
    const action = e.submitter ? e.submitter.value : null;
    const count = getBoxes().filter((b) => b.checked).length;
    if (count === 0) {
      e.preventDefault();
      return;
    }
    if (action === 'DISMISSED') {
      if (!window.confirm(dismissConfirmMessage(count))) {
        e.preventDefault();
      }
    }
  });

  update();
}
