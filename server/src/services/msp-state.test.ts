import { describe, expect, it } from 'vitest';
import { MspSessionState } from './msp-state.js';
import type { Item } from '../protocol.js';

const SESSION = '01a0b7e8-c692-7891-ac0e-7f768d162afc';

function item(over: Partial<Item> & { itemId: string }): Item {
  return { kind: 'agentMessage', revision: 1, status: 'inProgress', ...over };
}

describe('item folding', () => {
  it('renders an unknown kind generically rather than dropping it', () => {
    // MSP is additive: a kind this build predates must still reach the client.
    const state = new MspSessionState();
    state.apply('item/started', {
      sessionId: SESSION,
      viewCursor: 'c1',
      item: item({ itemId: 'i1', kind: 'hologram', fallbackText: 'did something new' }),
    });
    expect(state.get(SESSION).items).toHaveLength(1);
    expect(state.get(SESSION).items[0].kind).toBe('hologram');
  });

  it('replaces on an equal-or-higher revision and ignores a lower one', () => {
    const state = new MspSessionState();
    state.apply('item/started', {
      sessionId: SESSION,
      viewCursor: 'c1',
      item: item({ itemId: 'i1', revision: 2, text: 'v2' }),
    });
    // A late, stale full-item frame must never roll the transcript back.
    state.apply('item/updated', {
      sessionId: SESSION,
      viewCursor: 'c2',
      item: item({ itemId: 'i1', revision: 1, text: 'v1' }),
    });
    expect(state.get(SESSION).items[0].text).toBe('v2');

    state.apply('item/updated', {
      sessionId: SESSION,
      viewCursor: 'c3',
      item: item({ itemId: 'i1', revision: 3, text: 'v3' }),
    });
    expect(state.get(SESSION).items[0].text).toBe('v3');
  });

  it('accepts item/completed for an itemId it never saw start', () => {
    // Single-shot kinds and gap fills arrive exactly this way.
    const state = new MspSessionState();
    state.apply('item/completed', {
      sessionId: SESSION,
      viewCursor: 'c1',
      item: item({ itemId: 'i1', revision: 1, status: 'completed', text: 'done' }),
    });
    expect(state.get(SESSION).items).toHaveLength(1);
    expect(state.get(SESSION).items[0].status).toBe('completed');
  });

  it('appends deltas to the default text field without bumping the revision', () => {
    const state = new MspSessionState();
    state.apply('item/started', { sessionId: SESSION, viewCursor: 'c1', item: item({ itemId: 'i1' }) });
    state.apply('item/delta', { sessionId: SESSION, itemId: 'i1', delta: 'Hel', viewCursor: 'c2' });
    state.apply('item/delta', { sessionId: SESSION, itemId: 'i1', delta: 'lo', viewCursor: 'c3' });
    const folded = state.get(SESSION).items[0];
    expect(folded.text).toBe('Hello');
    // Deltas are ephemeral by definition; only a full-item frame moves revision.
    expect(folded.revision).toBe(1);
  });

  it('appends a numbered delta to the right summary part', () => {
    const state = new MspSessionState();
    state.apply('item/started', {
      sessionId: SESSION,
      viewCursor: 'c1',
      item: item({ itemId: 'i1', kind: 'reasoning', summary: [] }),
    });
    state.apply('item/delta', { sessionId: SESSION, itemId: 'i1', field: 'summary.0', delta: 'first', viewCursor: 'c2' });
    state.apply('item/delta', { sessionId: SESSION, itemId: 'i1', field: 'summary.1', delta: 'second', viewCursor: 'c3' });
    state.apply('item/delta', { sessionId: SESSION, itemId: 'i1', field: 'summary.0', delta: '!', viewCursor: 'c4' });
    expect(state.get(SESSION).items[0].summary).toEqual(['first!', 'second']);
  });

  it('keeps a delta that outran its item, then lets the durable item replace the stub', () => {
    const state = new MspSessionState();
    state.apply('item/delta', { sessionId: SESSION, itemId: 'i1', delta: 'orphan', viewCursor: 'c1' });
    expect(state.get(SESSION).items[0].text).toBe('orphan');

    state.apply('item/completed', {
      sessionId: SESSION,
      viewCursor: 'c2',
      item: item({ itemId: 'i1', revision: 1, status: 'completed', text: 'authoritative' }),
    });
    // The durable frame is authoritative and replaces the stub wholesale.
    expect(state.get(SESSION).items).toHaveLength(1);
    expect(state.get(SESSION).items[0].text).toBe('authoritative');
    expect(state.get(SESSION).items[0].status).toBe('completed');
  });

  it('advances the cursor to the newest value it has seen', () => {
    const state = new MspSessionState();
    state.apply('item/started', { sessionId: SESSION, viewCursor: 'c1', item: item({ itemId: 'i1' }) });
    state.apply('item/delta', { sessionId: SESSION, itemId: 'i1', delta: 'x', viewCursor: 'c2' });
    expect(state.get(SESSION).viewCursor).toBe('c2');
  });
});

describe('seeding', () => {
  it('is idempotent, so re-reading after a gap never duplicates the transcript', () => {
    const state = new MspSessionState();
    const items = [item({ itemId: 'i1', text: 'one' }), item({ itemId: 'i2', text: 'two' })];
    state.seed(SESSION, items, 'c5');
    state.seed(SESSION, items, 'c5');
    expect(state.get(SESSION).items).toHaveLength(2);
    expect(state.get(SESSION).seeded).toBe(true);
  });

  it('does not let a re-read roll back a live item that is already further along', () => {
    const state = new MspSessionState();
    state.apply('item/started', {
      sessionId: SESSION,
      viewCursor: 'c9',
      item: item({ itemId: 'i1', revision: 3, text: 'live' }),
    });
    state.seed(SESSION, [item({ itemId: 'i1', revision: 2, text: 'stale read' })], 'c1');
    expect(state.get(SESSION).items[0].text).toBe('live');
  });
});

describe('pending approvals', () => {
  const approval = {
    approvalId: 'a1',
    sessionId: SESSION,
    currentRequirementId: { approvalId: 'a1', sourceIndex: 0 },
    itemId: 'i1',
    rawArgs: '{"path":"/etc/hosts"}',
    availableChoices: [{ choiceId: 'allow_once', decision: 'approved', label: 'Allow once', scope: 'once' }],
    subject: { kind: 'tool', toolName: 'write_file' },
    toolName: 'write_file',
    turnId: 't1',
    viewCursor: 'c1',
  };

  it('records a notification and the re-issued request form identically', () => {
    const viaNotification = new MspSessionState();
    viaNotification.apply('approval/requested', approval);
    const viaRequest = new MspSessionState();
    // The host re-issues pending approvals as server-initiated REQUESTS too.
    viaRequest.apply('approval/request', approval);
    expect(viaNotification.allPendingApprovals()).toHaveLength(1);
    expect(viaRequest.allPendingApprovals()[0].approvalId).toBe('a1');
  });

  it('does not duplicate a re-issued approval, and refreshes the stage token', () => {
    const state = new MspSessionState();
    state.apply('approval/requested', approval);
    state.apply('approval/requested', approval);
    expect(state.allPendingApprovals()).toHaveLength(1);

    // Stage 2 of a multi-stage command: the decision must carry the NEW token.
    state.apply('approval/updated', {
      ...approval,
      currentRequirementId: { approvalId: 'a1', sourceIndex: 1 },
      change: { kind: 'requirementAdvanced' },
      viewCursor: 'c2',
    });
    expect(state.pendingApproval(SESSION, 'a1')?.currentRequirementId.sourceIndex).toBe(1);
    expect(state.allPendingApprovals()).toHaveLength(1);
  });

  it('reconstructs an approval whose opening frame was missed', () => {
    const state = new MspSessionState();
    const { rawArgs: _rawArgs, itemId: _itemId, toolName: _toolName, turnId: _turnId, ...rest } = approval;
    state.apply('approval/updated', { ...rest, change: { kind: 'choicesRefreshed' }, viewCursor: 'c3' });
    const pending = state.pendingApproval(SESSION, 'a1');
    expect(pending).toBeDefined();
    expect(pending?.subject.toolName).toBe('write_file');
  });

  it('clears on approval/resolved', () => {
    const state = new MspSessionState();
    state.apply('approval/requested', approval);
    state.apply('approval/resolved', {
      approvalId: 'a1',
      decision: 'approvedForSession',
      itemId: 'i1',
      policyResult: 'allow',
      resolvedBy: 'user',
      sessionId: SESSION,
      turnId: 't1',
      viewCursor: 'c4',
    });
    expect(state.allPendingApprovals()).toHaveLength(0);
  });
});

describe('user input prompts', () => {
  const prompt = {
    userInputId: 'u1',
    sessionId: SESSION,
    itemId: 'i1',
    toolName: 'ask_user',
    turnId: 't1',
    viewCursor: 'c1',
    questions: [{ questionId: 'q1', question: 'Which region?', choices: [{ label: 'eu' }] }],
  };

  it('tracks a prompt and clears it once settled', () => {
    const state = new MspSessionState();
    state.apply('userInput/requested', prompt);
    expect(state.allPendingUserInputs()).toHaveLength(1);
    state.apply('userInput/settled', {
      answers: [],
      decidedByCommandId: 'c1',
      outcome: 'answered',
      reason: null,
      sessionId: SESSION,
      userInputId: 'u1',
      viewCursor: 'c2',
    });
    expect(state.allPendingUserInputs()).toHaveLength(0);
  });
});

describe('session-level facts', () => {
  it('replaces the todo list wholesale, so an empty list clears it', () => {
    const state = new MspSessionState();
    state.apply('session/todoListChanged', {
      sessionId: SESSION,
      viewCursor: 'c1',
      revision: 1,
      sourceTool: 'todo_write',
      items: [{ text: 'ship it', status: 'inProgress' }],
    });
    expect(state.get(SESSION).todos).toHaveLength(1);
    state.apply('session/todoListChanged', {
      sessionId: SESSION,
      viewCursor: 'c2',
      revision: 2,
      sourceTool: 'todo_write',
      items: [],
    });
    expect(state.get(SESSION).todos).toEqual([]);
  });

  it('clears the goal on an explicit null rather than treating it as unchanged', () => {
    const state = new MspSessionState();
    state.apply('session/goalChanged', {
      sessionId: SESSION,
      viewCursor: 'c1',
      goal: { objective: 'ship', status: 'active', percentComplete: 10 },
    });
    expect(state.get(SESSION).goal?.objective).toBe('ship');
    state.apply('session/goalChanged', { sessionId: SESSION, viewCursor: 'c2', goal: null });
    expect(state.get(SESSION).goal).toBeNull();
  });

  it('accumulates token usage and tracks the context window', () => {
    const state = new MspSessionState();
    state.apply('session/tokenUsage', {
      sessionId: SESSION,
      viewCursor: 'c1',
      turnId: 't1',
      promptTokens: 100,
      totalTokens: 150,
      usage: { inputTokens: 100, outputTokens: 50 },
      cumulative: { promptTokens: 100, outputTokens: 50, totalTokens: 150 },
      sourceRange: {},
    });
    state.apply('session/contextUsage', {
      sessionId: SESSION,
      viewCursor: 'c2',
      pressure: 'low',
      usedTokens: 150,
      windowTokens: 1_007_997,
      sourceRange: {},
    });
    expect(state.get(SESSION).usage.cumulative?.totalTokens).toBe(150);
    expect(state.get(SESSION).context?.windowTokens).toBe(1_007_997);
  });

  it('records status, attention and a model change', () => {
    const state = new MspSessionState();
    state.apply('session/statusChanged', {
      sessionId: SESSION,
      status: 'running',
      attention: ['approvalPending'],
      viewCursor: 'c1',
    });
    state.apply('session/modelChanged', {
      sessionId: SESSION,
      modelId: 'muse-spark-1.3',
      providerId: 'meta',
      source: 'command',
      viewCursor: 'c2',
      sourceRange: {},
    });
    const view = state.get(SESSION);
    expect(view.status).toBe('running');
    expect(view.attention).toEqual(['approvalPending']);
    expect(view.model).toEqual({ modelId: 'muse-spark-1.3', providerId: 'meta' });
  });

  it('ignores a frame with no sessionId instead of inventing a session', () => {
    const state = new MspSessionState();
    state.apply('item/started', { viewCursor: 'c1', item: item({ itemId: 'i1' }) });
    expect(state.list()).toHaveLength(0);
  });

  it('ignores methods it does not know', () => {
    const state = new MspSessionState();
    state.apply('session/someFutureThing', { sessionId: SESSION, viewCursor: 'c1' });
    expect(state.get(SESSION).items).toHaveLength(0);
  });
});

describe('view gaps', () => {
  it('records the hole so the caller can re-anchor', () => {
    const state = new MspSessionState();
    state.apply('view/gap', { sessionId: SESSION, after: 'c10', next: 'c40' });
    expect(state.get(SESSION).gaps).toEqual([{ after: 'c10', next: 'c40' }]);
    // The cursor must NOT jump to `next`: the range between them is unwritten.
    expect(state.get(SESSION).viewCursor).toBeNull();
  });
});

describe('subscribers', () => {
  it('notifies once per folded frame and survives a failing listener', () => {
    const state = new MspSessionState();
    const seen: string[] = [];
    state.subscribe(() => {
      throw new Error('bad listener');
    });
    state.subscribe((id) => seen.push(id));
    state.apply('item/started', { sessionId: SESSION, viewCursor: 'c1', item: item({ itemId: 'i1' }) });
    expect(seen).toEqual([SESSION]);
  });

  it('stops notifying after unsubscribe', () => {
    const state = new MspSessionState();
    const seen: string[] = [];
    const off = state.subscribe((id) => seen.push(id));
    off();
    state.apply('item/started', { sessionId: SESSION, viewCursor: 'c1', item: item({ itemId: 'i1' }) });
    expect(seen).toEqual([]);
  });
});
