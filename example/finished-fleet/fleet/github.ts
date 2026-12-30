// Reads pull requests through the GitHub CLI, so the fleet never sees a token.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { clean } from './store.ts';
import type { Pr } from './types.ts';

const execute = promisify(execFile);
type Runs = Record<string, { ok: boolean | null; at: number }>;
const FIELDS = 'number,title,headRefName,state,isDraft,isCrossRepository,reviewDecision,mergeable,mergedAt,statusCheckRollup';

export function toPr(raw: any): Pr {
  const ci = { passed: 0, failed: 0, running: 0 };
  for (const check of raw.statusCheckRollup ?? []) {
    const result = check.conclusion || check.state || check.status;
    if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(result)) ci.passed += 1;
    else if (['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(result)) ci.failed += 1;
    else ci.running += 1;
  }
  const next = raw.isDraft ? 'draft'
    : raw.mergeable === 'CONFLICTING' ? 'has conflicts'
      : ci.failed ? 'checks failed'
        : raw.reviewDecision === 'CHANGES_REQUESTED' ? 'changes requested'
          : ci.running ? 'checks run'
            : raw.reviewDecision === 'REVIEW_REQUIRED' ? 'needs a review' : 'ready to merge';
  // A branch of a fork can have the same name as a task.
  return { number: raw.number, title: clean(raw.title, 200), branch: raw.isCrossRepository ? null : raw.headRefName, state: raw.state, mergedAt: raw.mergedAt ? Date.parse(raw.mergedAt) : null, ci, next };
}

const readPrs = async (cwd: string): Promise<Pr[]> => JSON.parse((await execute('gh',
  ['pr', 'list', '--state', 'all', '--limit', '100', '--json', FIELDS],
  { cwd, windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 })).stdout).map(toPr);

/** The last scheduled run of each workflow, by name. */
async function readRuns(cwd: string): Promise<Runs> {
  const { stdout } = await execute('gh', ['run', 'list', '--event', 'schedule', '--limit', '60', '--json', 'workflowName,conclusion,status,createdAt'], { cwd, windowsHide: true, timeout: 30_000 });
  const runs: Runs = {};
  for (const run of JSON.parse(stdout)) runs[run.workflowName] ??= { ok: run.status === 'completed' ? run.conclusion === 'success' : null, at: Date.parse(run.createdAt) };
  return runs;
}

export function followGithub({ cwd, onChange, read = () => readPrs(cwd), runs = () => readRuns(cwd), everyMs = 60_000 }: {
  cwd: string; onChange: (prs: Pr[], problem: string | null, runs: Runs) => void; read?: () => Promise<Pr[]>; runs?: () => Promise<Runs>; everyMs?: number;
}) {
  let prs: Pr[] = [];
  let last: Runs = {};
  let timer: Timer;
  let stopped = false;
  const tick = async () => {
    let problem: string | null = null;
    try { prs = await read(); } catch (error) {
      problem = error.code === 'ENOENT' ? 'gh is not installed' : clean((error.stderr || error.message).split('\n')[0], 120);
    }
    if (!problem) last = await runs().catch(() => last);
    if (stopped) return;
    onChange(prs, problem, last);
    timer = setTimeout(tick, everyMs);
  };
  tick();
  return () => { stopped = true; clearTimeout(timer); };
}
