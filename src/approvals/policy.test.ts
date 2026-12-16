import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIONS, isActionKind, needsApproval, ruleFor, runsWithoutApproval, systemMayRun, type ActionKind } from './policy';

/* The table of spec §8, row by row. A change here is a change of policy: it comes with an ADR. */
describe('permission model (spec §8, ADR 1004)', () => {
  const expect: [ActionKind, string][] = [
    ['job.ingest', 'auto'],
    ['job.score', 'auto_logged'],
    ['company.research', 'auto_logged'],
    ['draft.create', 'auto'],
    ['task.create', 'auto'],
    ['claim.change', 'approval'],
    ['scoring.weights.change', 'approval'],
    ['document.finalize', 'approval'],
    ['email.draft.create', 'approval'],
    ['calendar.event.create', 'approval'],
    ['form.prefill', 'approval'],
    ['sensitive.disclose', 'verbatim'],
    ['message.send', 'user_only'],
    ['email.send', 'user_only'],
    ['application.submit', 'user_only'],
    ['captcha.solve', 'user_only'],
    ['linkedin.automate', 'forbidden'],
    ['message.bulk_send', 'forbidden'],
  ];
  for (const [action, rule] of expect) it(`${action} is ${rule}`, () => assert.equal(ruleFor(action), rule));

  it('the system never sends, submits or solves a CAPTCHA, approved or not', () => {
    for (const a of ['message.send', 'email.send', 'application.submit', 'captcha.solve', 'linkedin.automate', 'message.bulk_send'] as const) {
      assert.equal(systemMayRun(a), false, a);
      assert.equal(needsApproval(a), false, a);
      assert.equal(runsWithoutApproval(a), false, a);
    }
  });

  it('every action has exactly one of the three answers', () => {
    for (const a of Object.keys(ACTIONS) as ActionKind[]) {
      const answers = [runsWithoutApproval(a), needsApproval(a), !systemMayRun(a)].filter(Boolean).length;
      assert.equal(answers, 1, a);
    }
  });

  it('knows its own actions only', () => {
    assert.equal(isActionKind('claim.change'), true);
    assert.equal(isActionKind('toString'), false);
    assert.equal(isActionKind('application.autosubmit'), false);
  });
});
