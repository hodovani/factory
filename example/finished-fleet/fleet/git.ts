import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export const run = (command: string, args: string[], cwd?: string) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export const git = (cwd: string, ...args: string[]) => run('git', args, cwd);
export const succeeds = (action: () => unknown) => { try { action(); return true; } catch { return false; } };

/** The main checkout, also when you ask from a worktree. */
export const mainCheckout = (cwd = process.cwd()) => dirname(resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir')));

export const worktreeFolder = (checkout: string, task: string) => join(dirname(checkout), `${basename(checkout)}-${task}`);

/** Where the branch of a task started. */
export const baseRef = (task: string) => `refs/fleet/base/${task}`;

export function addWorktree(checkout: string, task: string) {
  const folder = worktreeFolder(checkout, task);
  if (existsSync(folder)) return folder;
  const known = succeeds(() => git(checkout, 'rev-parse', '--verify', '--quiet', `refs/heads/${task}`));
  if (!known) git(checkout, 'update-ref', baseRef(task), 'HEAD');
  git(checkout, 'worktree', 'add', folder, ...(known ? [task] : ['-b', task]));
  return folder;
}
