// Collects the model from all sources and says when it changes.
import { readConfig } from './config.ts';
import { nextRun, readSchedules } from './cron.ts';
import { git } from './git.ts';
import { followGithub } from './github.ts';
import { followHc, openHc } from './hc.ts';
import { followHost, type Host } from './host.ts';
import { buildModel } from './state.ts';
import { docName, readStore } from './store.ts';
import { readSpecs, readTasks } from './tasks.ts';
import { readCodex } from './usage.ts';
import type { Store, Terminal } from './types.ts';

export function watchFleet({ checkout, fleet, onChange, details = true }: {
  checkout: string; fleet: string; onChange: (model: any) => void; details?: boolean;
}) {
  const config = readConfig(checkout);
  let hc = openHc();
  let store: Store = { pulses: {}, questions: [], nextQuestion: 1, firstMessages: {}, usage: {} };
  let terminals: Terminal[] = [];
  let files = { tasks: [], specs: [], branch: null, schedules: [], commits: [], codex: null };
  let github = { prs: [], problem: null, runs: {} };
  let taskProblem: string | null = null;
  let hcProblem: string | null = null;
  let host: Host | null = null;
  let known = false;
  let checkedAt = Date.now();

  const model = () => {
    const now = Date.now();
    const kinds = [...new Set(terminals.filter((item) => item.labels?.fleet === fleet && item.labels.agent).map((item) => item.labels.agent))];
    const usage = { ...store.usage, ...(files.codex && { codex: { windows: files.codex } }) };
    return {
      ...buildModel({ terminals, store, tasks: files.tasks, specs: files.specs, branch: files.branch, prs: github.prs, fleet, config, now }),
      host, store, hcProblem, taskProblem, known, checkedAt, githubProblem: github.problem, commits: files.commits,
      usage: [...new Set([...kinds, ...Object.keys(usage)])].map((name) => ({ name, windows: usage[name]?.windows ?? null })),
      cron: files.schedules.map((job) => ({ ...job, next: nextRun(job.cron, now), last: github.runs[job.name] ?? null })).sort((a, b) => (a.next ?? Infinity) - (b.next ?? Infinity)),
      watchdog: terminals.some((item) => item.state === 'live' && item.labels?.fleet === fleet && item.labels.role === 'watchdog'),
    };
  };
  const changed = () => onChange(model());
  const optional = <Value>(read: () => Value, other: Value): Value => { try { return read(); } catch { return other; } };
  const loadFiles = () => {
    try { files = { ...files, tasks: readTasks(checkout), specs: readSpecs(checkout) }; taskProblem = null; } catch (error) { taskProblem = error.message; }
    if (details) {
      files = {
        ...files, schedules: optional(() => readSchedules(checkout), []), codex: optional(readCodex, null),
        branch: optional(() => git(checkout, 'branch', '--show-current'), null),
        commits: optional(() => git(checkout, 'log', '--all', '--since=24.hours', '--format=%ct').split('\n').filter(Boolean).map((time) => Number(time) * 1000), []),
      };
    }
    checkedAt = Date.now();
  };
  const loadStore = async () => {
    try {
      if (hc.lost) hc = openHc();
      ({ store } = await readStore(hc, fleet));
      known = true;
    } catch (error) { hcProblem ??= error.message; }
    changed();
  };

  loadFiles();
  const stops = [followHc({ onChange: (update) => {
    ({ terminals, problem: hcProblem } = update);
    if (update.changed === 'all' || update.changed === `doc:${docName(fleet)}`) loadStore();
    else if (!update.changed?.startsWith('doc:')) changed();
  } })];
  if (details) {
    stops.push(followHost({ cwd: checkout, onChange: (next) => { host = next; changed(); } }));
    stops.push(followGithub({ cwd: checkout, onChange: (prs, problem, runs) => { github = { prs, problem, runs }; changed(); } }));
  }
  const timer = setInterval(() => { loadFiles(); changed(); }, 10_000);
  return { model, stop() { clearInterval(timer); stops.forEach((stop) => stop()); hc.close(); } };
}
