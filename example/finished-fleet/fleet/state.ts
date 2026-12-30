// Joins what hc, the store, tasks.md and GitHub know into one picture. No input or output here.
import { stateOf } from './hc.ts';
import { clean } from './store.ts';
import type { Config, Health, Pr, Pulse, Store, Task, Terminal } from './types.ts';

/** In the order in which a person should look at them. */
export const HEALTH: Health[] = ['asks', 'blocked', 'crashed', 'error', 'stalled', 'working', 'finished', 'unknown'];
export const NEEDS_YOU = new Set<Health>(['asks', 'blocked']);
export const FAULTS = new Set<Health>(['crashed', 'error', 'stalled']);

const crashed = (terminal: Terminal) =>
  ['lost', 'holder_lost', 'signaled', 'killed'].includes(terminal.reason ?? '')
  || (terminal.state === 'finished' && terminal.reason === 'exited' && terminal.exit_code !== 0);

function healthOf(terminal: Terminal, { pulse, asks, waitsForChild, stalledMs, now }: {
  pulse: Pulse | null; asks: boolean; waitsForChild: boolean; stalledMs: number; now: number;
}): Health {
  if (crashed(terminal)) return 'crashed';
  if (asks) return 'asks';
  const status = stateOf(terminal);
  if (status === 'blocked') return 'blocked';
  if (status === 'error') return 'error';
  if (status === 'done' || status === 'idle') return 'finished';
  // An agent without a status report is only known by its pulses.
  const last = Math.max(pulse?.at ?? 0, terminal.status_ms ?? 0, terminal.created_ms ?? 0);
  if (!waitsForChild && now - last > stalledMs) return 'stalled';
  return status || pulse ? 'working' : 'unknown';
}

function blockedText(terminal: Terminal) {
  const record = Object.values(terminal.records ?? {}).find(({ state }) => state === 'blocked');
  return clean(terminal.status?.msg || record?.msg || (record?.kind && `waits for a ${record.kind} in its terminal`), 200);
}

interface Spec { name: string; title: string }

const ORDER = ['ready', 'held', 'waiting'];

export function buildModel({ terminals, store, tasks, prs = [], specs = [], branch = null, fleet, config, now = Date.now() }: {
  terminals: Terminal[]; store: Pick<Store, 'pulses' | 'questions'>; tasks: Task[]; prs?: Pr[]; specs?: Spec[]; branch?: string | null;
  fleet: string; config: Config; now?: number;
}) {
  const mine = terminals.filter((terminal) => terminal.labels?.fleet === fleet && terminal.labels.role !== 'watchdog' && (terminal.state === 'live' || crashed(terminal)));
  const open = store.questions.filter((question) => !question.answer);
  const busy = (terminal: Terminal) => terminal.state === 'live' && !['done', 'idle'].includes(stateOf(terminal));
  const agents = mine.map((terminal) => {
    const fullName = terminal.name ?? terminal.address;
    const role = clean(terminal.labels.role ?? 'agent', 12);
    const task = terminal.labels.task ?? null;
    // A name can be used again. A pulse from before this start belongs to an older agent.
    const pulse = store.pulses[fullName]?.at >= (terminal.created_ms ?? 0) ? store.pulses[fullName] : null;
    const health = healthOf(terminal, {
      pulse, now, stalledMs: config.stalledMinutes * 60_000,
      asks: open.some((question) => question.terminal === terminal.address),
      waitsForChild: mine.some((child) => child.parent === terminal.address && busy(child)),
    });
    return {
      name: clean(fullName.replace(`${fleet}.`, ''), 32), role, task, health, address: terminal.address,
      kind: clean(terminal.labels.agent ?? '', 10),
      step: pulse?.step ?? '',
      text: (health === 'blocked' && blockedText(terminal)) || pulse?.text || clean(terminal.status?.msg, 200),
      progress: pulse?.progress ?? null,
      since: terminal.finished_ms ?? terminal.status_ms ?? terminal.created_ms ?? null,
      branch: task ?? (role === 'lead' ? branch : null),
      spec: tasks.find(({ id }) => id === task)?.spec ?? null,
      pr: prs.find((pr) => pr.branch && pr.state === 'OPEN' && pr.branch === (task ?? (role === 'lead' ? branch : null))) ?? null,
    };
  }).sort((a, b) => HEALTH.indexOf(a.health) - HEALTH.indexOf(b.health) || (a.since ?? 0) - (b.since ?? 0));

  const done = new Set(tasks.filter((task) => task.done).map((task) => task.id));
  const taken = new Set(agents.map((agent) => agent.task));
  const backlog = tasks.filter((task) => !task.done && !taken.has(task.id)).map((task) => {
    const waits = task.after.filter((id) => !done.has(id));
    const state = task.held ? 'held' : waits.length ? 'waiting' : 'ready';
    return { ...task, state, ready: state === 'ready', reason: task.held ?? (waits.length ? `waits for ${waits.join(', ')}` : '') };
  }).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const builders = agents.filter((agent) => agent.role === 'builder' && agent.health !== 'crashed').length;

  return {
    fleet, agents, backlog, open, prs,
    specs: specs.map((spec) => {
      const own = tasks.filter((task) => task.spec === spec.name);
      return { ...spec, total: own.length, done: own.filter((task) => task.done).length };
    }),
    answered: store.questions.filter((question) => question.answer),
    done: done.size, total: tasks.length,
    freePlaces: Math.max(0, config.builders - builders),
  };
}

export type Model = ReturnType<typeof buildModel>;
export interface Incident { key: string; text: string }

/** What the lead must hear about. The key stays the same while the problem lasts. */
export function incidents(model: Model): Incident[] {
  const lead = model.agents.find((agent) => agent.role === 'lead');
  const list = model.agents.filter((agent) => FAULTS.has(agent.health) && agent !== lead).map((agent) => ({
    key: `${agent.health}:${agent.address}`,
    text: `${agent.name} (${agent.task ?? agent.role}) is ${agent.health}. Read its screen with "hc read ${agent.address}" and decide: help it, or start it again.`,
  }));
  if (lead?.health === 'finished' && !model.open.length) {
    for (const agent of model.agents.filter(({ role, health }) => health === 'finished' && role !== 'lead')) {
      list.push({ key: `finished:${agent.address}:${agent.since}`, text: `${agent.name} (${agent.task ?? agent.role}) finished its turn. Continue with it.` });
    }
    const next = model.backlog.filter((task) => task.ready).slice(0, model.freePlaces);
    if (next.length) list.push({ key: `ready:${next.map((task) => task.id)}`, text: `Ready to start: ${next.map((task) => task.id).join(', ')}.` });
  }
  return list;
}
