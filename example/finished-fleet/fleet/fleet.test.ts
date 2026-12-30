import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentFor, parseRole } from './config.ts';
import { demoModel } from './demo.ts';
import { toPr } from './github.ts';
import { applyMessage, isReady, sendText } from './hc.ts';
import { deliverOutboxes, writeOutbox } from './messages.ts';
import { cells, cut, itemsOf, renderFrame, sparkline } from './render.ts';
import { nextRun } from './cron.ts';
import { parseClaude, parseCodex } from './usage.ts';
import { buildModel, incidents } from './state.ts';
import { addQuestion, answerQuestion, clean, deliverFirstMessage, fleetName, setPulse, updateStore } from './store.ts';
import { parseTasks } from './tasks.ts';
import { pressKey } from './view.ts';
import { dueIncidents } from './watchdog.ts';
import type { Config, Hc, Pr, Status, Store, Task, Terminal } from './types.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(readFileSync(`${root}fleet.config.json`, 'utf8'));
const now = 100 * 60_000;
const fakeHc = (call: Hc['call']): Hc => ({ lost: false, call, close() {} });
const emptyStore = (): any => ({ pulses: {}, questions: [], nextQuestion: 1 });
const terminal = (address: string, role: string, state: Status | null, extra: { task?: string; more?: object } = {}): any => ({ address, name: `x.${extra.task?.toLowerCase() ?? role}`, state: 'live', created_ms: now - 60_000, status_ms: now - 60_000, status: state && { state }, labels: { fleet: 'x', role, ...(extra.task && { task: extra.task }) }, ...extra.more });
const model = (terminals: Terminal[], { store = emptyStore(), tasks = [], prs = [] }: { store?: Store; tasks?: Task[]; prs?: Pr[] } = {}) => buildModel({ terminals, store, tasks, prs, fleet: 'x', config, now });
const healthOf = (item: Terminal, more?: { store?: Store }) => model([item], more).agents[0].health;

test('tasks: reads the lines and refuses unclear ones', () => {
  const [first, second] = parseTasks('- [x] T001 One\r\n- [ ] T002 [P] Two (after T001)\n');
  assert.equal(first.done, true);
  assert.deepEqual([second.title, second.parallel, second.after], ['Two', true, ['T001']]);
  assert.throws(() => parseTasks('- [ ] T001 One\n- [ ] T001 Two'), /two times/);
  assert.throws(() => parseTasks('- [ ] T001 One (after T009)'), /waits for T009/);
});

test('the example spec has valid tasks', () => {
  assert.equal(parseTasks(readFileSync(`${root}../spec/tasks.md`, 'utf8')).length, 4);
});

test('health: says who needs help', () => {
  assert.equal(healthOf(terminal('t1', 'builder', 'working')), 'working');
  assert.equal(healthOf(terminal('t1', 'builder', 'blocked')), 'blocked');
  assert.equal(healthOf(terminal('t1', 'builder', 'done')), 'finished');
  assert.equal(healthOf(terminal('t1', 'builder', null)), 'unknown');
  assert.equal(healthOf(terminal('t1', 'builder', 'working', { more: { state: 'finished', reason: 'exited', exit_code: 1 } })), 'crashed');
  assert.equal(healthOf(terminal('t1', 'builder', 'working', { more: { state: 'finished', reason: 'killed', exit_code: 1 } })), 'crashed');
  assert.equal(healthOf(terminal('t1', 'builder', 'working', { more: { created_ms: 1, status_ms: 1 } })), 'stalled');
  assert.equal(model([terminal('t1', 'builder', 'done', { more: { state: 'finished', reason: 'exited', exit_code: 0 } })]).agents.length, 0);
});

test('health: a parent that waits for a busy child is not stalled', () => {
  const old = { created_ms: 1, status_ms: 1 };
  const result = model([terminal('t1', 'lead', 'working', { more: old }), terminal('t2', 'builder', 'working', { more: { parent: 't1' } })]);
  assert.equal(result.agents.find(({ role }) => role === 'lead').health, 'working');
});

test('health: an agent without a status is known by its pulse', () => {
  const store = emptyStore();
  setPulse(store, 'x.builder', { step: 'test', text: 'hi' }, now);
  assert.equal(healthOf(terminal('t1', 'builder', null), { store }), 'working');
});

test('model: other fleets stay out, and the backlog says what it waits for', () => {
  const other = terminal('t9', 'builder', 'working');
  other.labels.fleet = 'y';
  const tasks = parseTasks('- [x] T001 A\n- [ ] T002 B (after T001)\n- [ ] T003 C (after T002)\n- [ ] T004 D');
  const result = model([other, terminal('t1', 'builder', 'working', { task: 'T004' })], { tasks });
  assert.equal(result.agents.length, 1);
  assert.deepEqual(result.backlog.map(({ id, reason }) => [id, reason]), [['T002', ''], ['T003', 'waits for T002']]);
  assert.equal(result.freePlaces, 2);
});

test('questions: an answer by number, once', () => {
  const store = emptyStore();
  const id = addQuestion(store, { from: 'x.t1', terminal: 't1', question: 'Which?', options: ['A: fast', 'B: safe'] }, now);
  assert.equal(healthOf(terminal('t1', 'builder', 'done'), { store }), 'asks');
  assert.throws(() => answerQuestion(store, id, '3'), /number of an option/);
  assert.equal(answerQuestion(store, id, '2').answer, 'B');
  assert.throws(() => answerQuestion(store, id, '1'), /already has/);
  assert.throws(() => addQuestion(store, { from: 'x.t1', terminal: 't1', question: 'Which?', options: ['A'] }), /2 to 4/);
});

test('store: two writers do not lose data', async () => {
  let doc = { value: null, version: 0 };
  let race = true;
  const hc = fakeHc(async (method, params: any) => {
    if (method === 'doc.get') return structuredClone(doc);
    if (race) { race = false; doc = { value: { ...emptyStore(), pulses: { other: { step: 'a' } } }, version: 1 }; }
    if (params.version !== doc.version) throw Object.assign(new Error('conflict'), { kind: 'conflict' });
    doc = { value: structuredClone(params.value), version: doc.version + 1 };
    return { version: doc.version };
  });
  await updateStore(hc, 'x', (store) => setPulse(store, 'me', { step: 'b', text: '' }));
  assert.deepEqual(Object.keys(doc.value.pulses), ['other', 'me']);
});

test('text from an agent cannot control the terminal', () => {
  assert.equal(clean('a\x1b[2Jb\r\nc\u202e'), 'ab c');
  assert.equal(cut('日本語', 4), '日…');
  assert.ok(renderFrame(demoModel(config), { width: 60, color: false }).every((line) => [...line].length <= 60));
});

test('watchdog: waits, says it once, and again after a new problem', () => {
  const tasks = parseTasks('- [ ] T001 A');
  const list = incidents(model([terminal('t1', 'lead', 'done'), terminal('t2', 'builder', 'error', { task: 'T001' })], { tasks }));
  assert.deepEqual(list.map(({ key }) => key), ['error:t2']);
  const memory = new Map();
  assert.equal(dueIncidents(memory, list, 0, 60).length, 0);
  assert.equal(dueIncidents(memory, list, 60, 60).length, 1);
  memory.get('error:t2').sent = true;
  assert.equal(dueIncidents(memory, list, 99, 60).length, 0);
  dueIncidents(memory, [], 100, 60);
  assert.equal(memory.size, 0);
});

test('watchdog: a finished lead hears about ready tasks, a busy lead does not', () => {
  const tasks = parseTasks('- [ ] T001 A');
  assert.match(incidents(model([terminal('t1', 'lead', 'done')], { tasks }))[0].text, /T001/);
  assert.equal(incidents(model([terminal('t1', 'lead', 'working')], { tasks })).length, 0);
});

test('keys: select, answer by number and by text', () => {
  const demo = demoModel(config);
  const items = itemsOf(demo, null);
  const state = pressKey({ selected: null, typing: null, notice: '' }, { name: 'tab' }, items).state;
  assert.equal(state.selected, 'question:Q2');
  assert.deepEqual(pressKey(state, { sequence: '2' }, items).action, { kind: 'answer', id: 'Q2', answer: '2' });
  assert.equal(pressKey(state, { sequence: '4' }, items).action, undefined);
  let typed = pressKey(state, { name: 't', sequence: 't' }, items).state;
  for (const char of 'q 1') typed = pressKey(typed, { sequence: char }, items).state;
  assert.deepEqual(pressKey(typed, { name: 'return' }, items).action, { kind: 'answer', id: 'Q2', answer: 'q 1' });
  const agent = items.find(({ kind }) => kind === 'agent');
  assert.equal(pressKey({ ...state, selected: agent.key }, { name: 'return' }, items).action.kind, 'open');
  assert.equal(pressKey(state, { name: 'tab' }, items).state.selected, 'question:Q3');
  assert.equal(pressKey({ ...state, selected: 'question:Q3' }, { name: 'tab' }, items).state.selected, 'question:Q2');
});

test('hc events change the list of terminals', () => {
  const list = new Map();
  applyMessage(list, { id: 1, result: { terminals: [{ address: 't1', state: 'live' }] } });
  applyMessage(list, { method: 'event', params: { type: 'status', terminal: 't1', data: { status: { state: 'blocked' }, status_ms: 5 } } });
  assert.equal(list.get('t1').status.state, 'blocked');
  assert.equal(applyMessage(list, { method: 'event', params: { type: 'doc', data: { name: 'fleet-x' } } }), 'doc:fleet-x');
  applyMessage(list, { method: 'event', params: { type: 'removed', terminal: 't1' } });
  assert.equal(list.size, 0);
});

test('pull requests: the next step', () => {
  const pr = (more) => toPr({ number: 1, title: 'x', headRefName: 'T001', state: 'OPEN', statusCheckRollup: [{ conclusion: 'SUCCESS' }], ...more });
  assert.equal(pr({}).next, 'ready to merge');
  assert.equal(pr({ statusCheckRollup: [{ status: 'IN_PROGRESS', conclusion: '' }] }).next, 'checks run');
  assert.equal(pr({ mergeable: 'CONFLICTING' }).next, 'has conflicts');
  assert.equal(pr({ isCrossRepository: true }).branch, null);
});

test('roles: every role works with every agent, on each system', () => {
  for (const file of readdirSync(`${root}roles`)) {
    const text = readFileSync(`${root}roles/${file}`, 'utf8');
    for (const agent of Object.values((config as Config).agents)) { const role = parseRole(text, agent); assert.ok(role.command && role.instructions); };
  }
  assert.match(parseRole('---\nreadOnly: true\n---\nHi', config.agents.claude).command, /disallowedTools/);
  assert.throws(() => agentFor(config, 'lead', 'nobody'), /no agent "nobody"/);
  assert.equal(fleetName('/home/me/My Very Long Project Name').length, 17);
});

test('an open question never gets text, also when it is only a record', async () => {
  const trust: Terminal = { address: 't1', state: 'live', created_ms: 1, status: null, records: { 'startup/trust': { kind: 'permission', state: 'blocked' } } };
  assert.equal(isReady(trust, true, now), false);
  assert.equal(isReady({ ...trust, records: {} }, false, now), false);
  assert.equal(isReady({ ...trust, records: {} }, true, now), true);
  assert.equal(isReady({ ...trust, records: {}, status: { state: 'idle' } }, false, now), true);
  const sent = [];
  const hc = fakeHc(async (method) => { if (method === 'terminal.send') sent.push(method); return trust; });
  await assert.rejects(sendText(hc, 't1', 'hello'), /waits for your answer/);
  assert.equal(sent.length, 0);
  assert.equal(healthOf(terminal('t1', 'builder', null, { more: { records: trust.records } })), 'blocked');
});

test('a first message without its Enter is sent again', async () => {
  const keys: string[] = [];
  const agent = () => ({ ...terminal('t1', 'reviewer', keys.length ? 'working' : 'idle'), turn: 0 });
  const hc = fakeHc(async (method, params: any) => {
    if (method === 'terminal.keys') keys.push(...params.keys);
    return method === 'doc.get' ? { value: null, version: 0 } : agent();
  });
  assert.equal(await deliverFirstMessage(hc, 'x', 't1', { text: 'Review T001', quiet: false }), true);
  assert.deepEqual(keys, ['enter']);
}, 10_000);

test('a sandboxed agent sends through its worktree, and only as itself', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'fleet-'));
  let store: any = null;
  const said: string[] = [];
  const agent = { ...terminal('t1', 'x.t002', 'working'), cwd: folder, labels: { fleet: 'x', role: 'builder' } };
  const hc = fakeHc(async (method, params: any) => {
    if (method === 'terminal.list') return { terminals: [agent] };
    if (method === 'doc.set') store = params.value;
    return { value: store, version: 0 };
  });
  assert.throws(() => writeOutbox(folder, 't1', { kind: 'ask', question: 'Which?', options: ['One'] }), /2 to 4 options/);
  writeOutbox(folder, 't1', { kind: 'ask', question: 'Which?', options: ['One', 'Two'] }, 1);
  writeOutbox(folder, 't9', { kind: 'pulse', step: 'build', text: 'I am another agent' }, 2);
  writeOutbox(folder, 't1', { kind: 'report', text: 'done' }, 3);
  await deliverOutboxes(hc, 'x', (text) => said.push(text));
  assert.equal(store.questions[0].terminal, 't1');
  assert.deepEqual(store.pulses, {});
  // No lead runs, so the report waits.
  assert.deepEqual(readdirSync(join(folder, '.fleet', 'outbox')).map((name) => name.split('-')[0]), ['3']);
  rmSync(folder, { recursive: true });
});

test('view: fits every size, and the selected question stays visible', () => {
  const demo = demoModel(config);
  for (const [width, height] of [[60, 20], [80, 24], [106, 40], [106, 66], [200, 90]]) {
    const lines = renderFrame(demo, { width, height, color: false, selected: 'question:Q2', footer: 'q quit' });
    assert.equal(lines.length, height);
    assert.ok(lines.every((line) => cells(line) === width), `${width}x${height}`);
    if (height >= 40) assert.ok(lines.some((line) => line.includes('2 Refuse requests')), `${width}x${height}`);
  }
  const all = renderFrame(demo, { width: 106, height: 66, color: false }).join('\n');
  for (const title of ['HEALTH', 'FLEET', 'BACKLOG', 'QUESTIONS', 'PULSE', 'REVIEW / MERGE', 'CRON', 'ACTIVITY', 'OPEN PRS']) assert.ok(all.includes(title), title);
});

test('questions: the lead answers by rule, the user can change it', () => {
  const store = emptyStore();
  const ask = (more?: object) => addQuestion(store, { from: 'x.t1', terminal: 't1', question: 'Which?', options: ['A', 'B'], ...more }, now);
  const [first, second] = [ask(), ask({ onlyUser: true })];
  assert.equal(answerQuestion(store, first, '1', { by: 'rule' }).by, 'rule');
  assert.throws(() => answerQuestion(store, first, '2', { by: 'rule' }), /already has/);
  assert.equal(answerQuestion(store, first, '2').answer, 'B');
  assert.throws(() => answerQuestion(store, second, '1', { by: 'rule' }), /Only the user/);
});

test('tasks: a held task is not ready', () => {
  const tasks = parseTasks('- [ ] T001 Send mails (held: the user decides)');
  assert.deepEqual([tasks[0].title, model([], { tasks }).backlog[0].state], ['Send mails', 'held']);
});

test('cron: finds the next run in UTC', () => {
  const from = Date.UTC(2026, 11, 28, 14, 7);
  assert.equal(nextRun('*/20 * * * *', from), Date.UTC(2026, 11, 28, 14, 20));
  assert.equal(nextRun('0 6 * * 1', from), Date.UTC(2027, 0, 4, 6));
  assert.equal(nextRun('0 9 3 * *', from), Date.UTC(2027, 0, 3, 9));
  assert.equal(nextRun('0 9 * JAN SUN', from), Date.UTC(2027, 0, 3, 9));
  assert.equal(nextRun('bad', from), null);
  assert.equal(nextRun('99 * * * *', from), null);
});

test('usage: reads the numbers of Codex and Claude Code, and accepts none', () => {
  const line = JSON.stringify({ payload: { rate_limits: { primary: { used_percent: 12, window_minutes: 10080, resets_at: 5 } } } });
  assert.deepEqual(parseCodex(`cut off\n${line}\n{}`), [{ name: 'week', used: 12, resetsAt: 5000 }]);
  assert.equal(parseCodex('{}'), null);
  assert.equal(parseClaude({ rate_limits: { five_hour: { used_percentage: 3, resets_at: 1 } } })[0].name, '5h');
  assert.equal(parseClaude({}), null);
  assert.equal(sparkline([now, now - 1000], now).peak, 2);
});
