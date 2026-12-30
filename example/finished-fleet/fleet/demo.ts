// Made-up data, to see the view without agents.
import { nextRun } from './cron.ts';
import { buildModel } from './state.ts';
import type { Config, Pr, Pulse, Status, Store, Task, Terminal } from './types.ts';

export function demoModel(config: Config, now = Date.now()) {
  const ago = (minutes: number) => now - minutes * 60_000;
  const agent = (address: string, name: string, role: string, task: string | null, state: Status, minutes: number, extra: { kind?: string; msg?: string; more?: Partial<Terminal> } = {}): Terminal => ({
    address, name: `demo.${name}`, state: 'live', created_ms: ago(minutes + 30), status_ms: ago(minutes), parent: role === 'lead' ? null : 't1',
    labels: { fleet: 'demo', role, agent: extra.kind ?? 'claude', ...(task && { task }) }, status: { state, msg: extra.msg }, ...extra.more,
  });
  const terminals = [
    agent('t1', 'lead', 'lead', null, 'working', 2),
    agent('t2', 't002', 'builder', 'T002', 'working', 6, { kind: 'codex' }),
    agent('t3', 't003', 'builder', 'T003', 'done', 4),
    agent('t4', 't004', 'builder', 'T004', 'blocked', 3, { msg: 'Allow: npm test' }),
    agent('t5', 't001-reviewer', 'reviewer', 'T001', 'working', 40, { kind: 'muse' }),
    agent('t6', 't001', 'builder', 'T001', 'done', 12, { kind: 'codex' }),
  ];
  const pulse = (step: string, text: string, progress: number | null, minutes: number): Pulse => ({ step, text, progress, at: ago(minutes) });
  const store: Pick<Store, 'pulses' | 'questions'> = {
    pulses: {
      'demo.lead': pulse('wait', 'two builders and one review are running', null, 2),
      'demo.t002': pulse('test', 'counter resets after one minute', 60, 1),
      'demo.t003': pulse('ask', 'waits for an answer', 40, 4),
      'demo.t004': pulse('test', 'running the checks', 80, 3),
      'demo.t001-reviewer': pulse('read', 'reading the diff', 10, 40),
    },
    questions: [
      { id: 'Q2', from: 'demo.t003', terminal: 't3', question: 'What happens when the counter store is down?', why: 'The spec does not say it, and both choices are easy to build.',
        options: [{ label: 'Let requests pass', effect: 'users notice nothing, no limit meanwhile' }, { label: 'Refuse requests', effect: 'safe, but the API is down too' }], askedAt: ago(4), onlyUser: true, by: null, answer: null, answeredAt: null, delivered: false },
      { id: 'Q1', from: 'demo.lead', terminal: 't1', question: 'Count per user or per API key?', why: '', onlyUser: false, options: [], askedAt: ago(90), answer: 'Per API key', answeredAt: ago(80), by: 'user', delivered: true },
      { id: 'Q3', from: 'demo.t002', terminal: 't2', question: 'Name of the Redis key', why: 'Any name works.', options: [{ label: 'limit:<key>', effect: 'short' }, { label: 'rate-limit:<key>', effect: 'clear' }], askedAt: ago(30), onlyUser: false, answer: 'limit:<key>', answeredAt: ago(29), by: 'rule', delivered: true },
    ],
  };
  const task = (id: string, title: string, done: boolean, after: string[] = [], held: string | null = null): Task => ({ id, title, done, parallel: false, after, held, spec: '001-rate-limit' });
  const tasks = [task('T001', 'Agree on the limits', false), task('T002', 'Count the requests', false), task('T003', 'Handle a store failure', false), task('T004', 'Return error 429', false),
    task('T005', 'Show the limit in the docs', false), task('T006', 'Load test', false, ['T002', 'T004']), task('T007', 'Mail customers about the limit', false, [], 'the user decides the date'), task('T000', 'Choose the store', true)];
  const pr = (number: number, branch: string | null, title: string, next: string, ci: Pr['ci'], state = 'OPEN'): Pr => ({ number, branch, title, next, ci, state, mergedAt: state === 'MERGED' ? ago(200) : null });
  const prs = [
    pr(12, 'rate-limit', 'Limit requests per API key', 'draft', { passed: 5, failed: 0, running: 2 }), pr(14, 'T002', 'Count the requests', 'checks run', { passed: 4, failed: 0, running: 3 }),
    pr(13, 'T004', 'Return error 429', 'checks failed', { passed: 6, failed: 1, running: 0 }),
    ...[2, 3, 3, 4, 7, 8, 8, 8, 9, 15, 20].map((hours, index) => ({ ...pr(11 - index, null, 'Merged', '', { passed: 7, failed: 0, running: 0 }, 'MERGED'), mergedAt: ago(hours * 60 + 5) })),
  ];
  const cron = ([['Nightly load test', '0 2 * * *', 700, true], ['Check the links', '0 6 * * 1', 5200, false]] as [string, string, number, boolean][]).map(([name, line, last, ok]) => ({ name, cron: line, next: nextRun(line, now), last: { ok, at: ago(last) } }));
  const specs = [{ name: '001-rate-limit', title: 'Limit requests per API key' }];
  return {
    ...buildModel({ terminals, store, tasks, prs, specs, branch: 'rate-limit', fleet: 'demo', config, now }), cron, commits: [], checkedAt: ago(0.1), watchdog: true, hcProblem: null, githubProblem: null, taskProblem: null,
    host: { cpu: 0.31, cores: 16, memory: { used: 39.7 * 2 ** 30, total: 64 * 2 ** 30 }, disk: { used: 740 * 2 ** 30, total: 950 * 2 ** 30 } },
    usage: [{ name: 'claude', windows: [{ name: '5h', used: 24, resetsAt: now + 7_200_000 }, { name: 'week', used: 41, resetsAt: now + 300_000_000 }] }, { name: 'codex', windows: [{ name: 'week', used: 78, resetsAt: now + 200_000_000 }] }, { name: 'muse', windows: null }],
  };
}
