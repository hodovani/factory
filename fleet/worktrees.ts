import { closeSync, existsSync, openSync, unlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { git, type Identity, type TaskRun } from "./state.ts";
import { recordTaskBase, recordTaskProof, taskTip, type Task } from "./tasks.ts";

export async function fleetLock<T>(repo: Identity, name: "launch", run: () => Promise<T>): Promise<T> {
  const path = join(repo.common, `fleet-${name}.lock`);
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new Error(`Another fleet ${name} is in progress. Try again after it ends.`);
  }
  try {
    return await run();
  } finally {
    closeSync(fd);
    unlinkSync(path);
  }
}

export function branch(root: string) {
  return git(root, "symbolic-ref", "--short", "HEAD");
}

export function taskFolder(repo: Identity, id: string) {
  return join(dirname(repo.root), `${basename(repo.root)}-${repo.hash}-${id.toLowerCase()}`);
}

export function worktreeExists(repo: Identity, cwd: string, id: string) {
  const records = git(repo.root, "worktree", "list", "--porcelain", "-z").split("\0\0");
  return records.some((record) => {
    const fields = record.split("\0");
    const path = fields[0]?.slice("worktree ".length);
    return path && resolve(path) === resolve(cwd) && fields.includes(`branch refs/heads/${id}`);
  });
}

export function createWorktree(repo: Identity, id: string, feature: string) {
  const cwd = taskFolder(repo, id);
  if (worktreeExists(repo, cwd, id)) return cwd;
  if (existsSync(cwd)) throw new Error(`The worktree path already exists: ${cwd}`);
  const ref = `refs/fleet/base/${id}`;
  const base = Bun.spawnSync(["git", "-C", repo.root, "show-ref", "--verify", "--quiet", ref]);
  if (base.exitCode !== 0) recordTaskBase(repo.root, id, feature);
  const existing = Bun.spawnSync(["git", "-C", repo.root, "show-ref", "--verify", "--quiet", `refs/heads/${id}`]);
  if (existing.exitCode === 0) {
    if (base.exitCode !== 0) {
      git(repo.root, "update-ref", "-d", ref);
      throw new Error(`Branch ${id} already exists without a fleet base.`);
    }
    git(repo.root, "worktree", "add", "--", cwd, id);
  } else {
    git(repo.root, "worktree", "add", "-b", id, "--", cwd, ref);
  }
  return cwd;
}

export function removeWorktree(repo: Identity, id: string, run?: TaskRun): string | undefined {
  const cwd = run?.worktree ?? taskFolder(repo, id);
  if (cwd !== taskFolder(repo, id) || !worktreeExists(repo, cwd, id)) return;
  if (git(cwd, "status", "--porcelain", "--untracked-files=all")) return cwd;
  git(repo.root, "worktree", "remove", "--", cwd);
}

export async function taskInstructions(root: string, task: Task) {
  const text = await Bun.file(join(root, task.file)).text();
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^## ${task.id}(?: |$)`).test(line));
  if (start < 0) throw new Error(`Add a section for ${task.id} in ${task.file}.`);
  const remainder = lines.slice(start + 1);
  const next = remainder.findIndex((line) => /^## /.test(line));
  const section = remainder.slice(0, next < 0 ? undefined : next).join("\n").trim();
  const agent = /^(?:- )?Agent: `?([a-z0-9_-]+)`?\s*$/m.exec(section)?.[1];
  const check = /^(?:- )?Check: (.+)$/m.exec(section)?.[1]?.trim().replace(/^`(.*)`$/, "$1");
  return { section, agent, check };
}

export async function checkTask(repo: Identity, task: Task) {
  const cwd = taskFolder(repo, task.id);
  if (!worktreeExists(repo, cwd, task.id)) throw new Error(`Start the builder for ${task.id} first.`);
  const { check } = await taskInstructions(repo.root, task);
  if (!check) throw new Error(`Add a Check command for ${task.id}.`);
  const tip = taskTip(repo.root, task.id);
  const clean = () => git(cwd, "status", "--porcelain", "--untracked-files=all") === "";
  if (!clean()) throw new Error(`Clean the worktree for ${task.id} before you check it.`);
  recordTaskProof(repo.root, task.id, "checked");
  const argv = process.platform === "win32" ? [process.env.ComSpec ?? "cmd.exe", "/d", "/s", "/c", check]
    : ["sh", "-c", check];
  const child = Bun.spawn(argv, { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  if (await child.exited !== 0 || !clean()) {
    if (taskTip(repo.root, task.id) === tip) recordTaskProof(repo.root, task.id, "checked");
    throw new Error(`The check for ${task.id} failed or left worktree changes.`);
  }
  recordTaskProof(repo.root, task.id, "checked", tip);
  return tip;
}
