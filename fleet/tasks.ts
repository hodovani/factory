import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const taskId = /^T\d{3,}$/;
const taskLine = /^- \[([ x])\] (T\d{3,}) (.+)$/;

export type Task = {
  id: string;
  title: string;
  done: boolean;
  parallel: boolean;
  after: string[];
  held?: string;
  file: string;
  line: number;
};

export function parseTasks(sources: { file: string; text: string }[]): Task[] {
  const tasks: Task[] = [];
  const seen = new Map<string, Task>();
  for (const { file, text } of sources) {
    let inFence = false;
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence || !line.startsWith("- [")) continue;
      const location = `${file}:${index + 1}`;
      const match = taskLine.exec(line.trimEnd());
      if (!match) throw new Error(`${location} Write a task ID and title after the checkbox.`);
      const [, check, id, description] = match;
      const previous = seen.get(id);
      if (previous) throw new Error(`${location} Duplicate ${id}. First used at ${previous.file}:${previous.line}.`);
      const parallel = description.startsWith("[P] ");
      let title = parallel ? description.slice(4) : description;
      let after: string[] | undefined;
      let held: string | undefined;
      for (;;) {
        const suffix = / \((after|held:)(?:\s+([^()]*))?\)$/.exec(title);
        if (!suffix) break;
        const value = suffix[2]?.trim();
        if (!value) throw new Error(`${location} Add a value for ${suffix[1]}.`);
        if (suffix[1] === "after") {
          if (after) throw new Error(`${location} Use one dependency list per task.`);
          after = value.split(",").map((id) => id.trim());
          for (const dependency of after) {
            if (!seen.has(dependency)) {
              throw new Error(`${location} Dependency ${dependency} must name an earlier task.`);
            }
          }
        } else {
          if (held) throw new Error(`${location} Use one hold reason per task.`);
          held = value;
        }
        title = title.slice(0, suffix.index);
      }
      if (title === "[P]" || !title.trim()) throw new Error(`${location} Add a task title.`);
      const task = { id, title, done: check === "x", parallel, after: after ?? [], held, file, line: index + 1 };
      tasks.push(task);
      seen.set(id, task);
    }
  }
  return tasks;
}

export async function readTasks(root: string): Promise<Task[]> {
  const files = Array.from(new Bun.Glob("specs/*/tasks.md").scanSync({ cwd: root })).sort();
  return parseTasks(await Promise.all(files.map(async (file) => ({
    file,
    text: await Bun.file(resolve(root, file)).text(),
  }))));
}

export type BacklogItem = { task: Task } & (
  { state: "ready" } | { state: "waiting"; waitingFor: string[] } | { state: "held"; reason: string }
);

export function backlog(tasks: Task[], assigned: ReadonlySet<string> = new Set()): BacklogItem[] {
  const done = new Set(tasks.filter((task) => task.done).map((task) => task.id));
  const items = tasks.filter((task) => !task.done && !assigned.has(task.id)).map((task): BacklogItem => {
    if (task.held) return { task, state: "held", reason: task.held };
    const waitingFor = task.after.filter((id) => !done.has(id));
    return waitingFor.length ? { task, state: "waiting", waitingFor } : { task, state: "ready" };
  });
  return items.sort((a, b) => Number(b.state === "ready") - Number(a.state === "ready"));
}

export function formatBacklog(items: BacklogItem[]): string {
  return items.map((item) => {
    const { state, task } = item;
    const reason = state === "held" ? ` (held: ${item.reason})`
      : state === "waiting" ? ` (after ${item.waitingFor.join(", ")})` : "";
    return `${state}  ${task.id}  ${task.title}${reason}`;
  }).join("\n") || "No tasks in the backlog.";
}

function git(root: string, ...args: string[]) {
  return Bun.spawnSync(["git", "-C", root, ...args], { stdout: "pipe", stderr: "pipe" });
}

function gitText(root: string, ...args: string[]): string {
  const result = git(root, ...args);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString().trim() || "Git command failed.");
  return result.stdout.toString().trim();
}

function baseRef(id: string): string {
  if (!taskId.test(id)) throw new Error("Use a task ID such as T002.");
  return `refs/fleet/base/${id}`;
}

// Call before creating the task worktree. An existing base must never change.
export function recordTaskBase(root: string, id: string, start = "HEAD"): void {
  const ref = baseRef(id);
  const commit = gitText(root, "rev-parse", "--verify", "--end-of-options", `${start}^{commit}`);
  gitText(root, "update-ref", ref, commit, "");
}

function commitFor(root: string, ref: string, missing: string): string {
  const result = git(root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  if (result.exitCode !== 0) throw new Error(missing);
  return result.stdout.toString().trim();
}

export function taskTip(root: string, id: string): string {
  baseRef(id);
  return commitFor(root, `refs/heads/${id}`, `Branch ${id} does not exist.`);
}

export function recordTaskProof(root: string, id: string, kind: "checked" | "reviewed", tip?: string) {
  const current = taskTip(root, id);
  const ref = `refs/fleet/${kind}/${id}`;
  if (tip === undefined) {
    gitText(root, "update-ref", "-d", ref);
  } else {
    if (tip !== current) throw new Error(`The tip of ${id} changed. Check and review the current commit.`);
    gitText(root, "update-ref", ref, current);
  }
}

export async function finishTask(root: string, id: string, stopAgents?: () => Promise<void>): Promise<boolean> {
  const base = baseRef(id);
  const lock = gitText(root, "rev-parse", "--path-format=absolute", "--git-path", "fleet-finish.lock");
  let fd: number;
  try {
    fd = openSync(lock, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("A task finish is in progress. Try again after it ends.");
    }
    throw error;
  }
  try {
    const task = (await readTasks(root)).find((task) => task.id === id);
    if (!task) throw new Error(`Task ${id} does not exist.`);
    if (task.done) return false;
    gitText(root, "symbolic-ref", "--quiet", "HEAD");
    const start = commitFor(root, base, `Task ${id} has no saved base.`);
    const tip = commitFor(root, `refs/heads/${id}`, `Branch ${id} does not exist.`);
    if (start === tip || git(root, "merge-base", "--is-ancestor", start, tip).exitCode !== 0) {
      throw new Error(`Branch ${id} has no commits beyond its saved base.`);
    }
    if (git(root, "merge-base", "--is-ancestor", tip, "HEAD").exitCode !== 0) {
      throw new Error(`Merge branch ${id} into the current branch before you finish the task.`);
    }
    const requireProof = () => {
      for (const [kind, command] of [
        ["checked", `check-task ${id}`], ["reviewed", `review-task ${id} ${tip} pass`],
      ] as const) {
        const proof = git(root, "rev-parse", "--verify", "--quiet", `refs/fleet/${kind}/${id}`);
        if (proof.exitCode !== 0 || proof.stdout.toString().trim() !== tip) {
          throw new Error(`Run bun fleet ${command} after you verify commit ${tip}.`);
        }
      }
    };
    requireProof();
    if (gitText(root, "status", "--porcelain", "--", task.file)) {
      throw new Error(`Commit or move changes in ${task.file} before you finish the task.`);
    }
    await stopAgents?.();
    if (taskTip(root, id) !== tip || git(root, "merge-base", "--is-ancestor", tip, "HEAD").exitCode !== 0 ||
        gitText(root, "status", "--porcelain", "--", task.file)) {
      throw new Error(`Task ${id} changed during completion. Check it again.`);
    }
    requireProof();
    const file = resolve(root, task.file);
    const original = readFileSync(file, "utf8");
    const lines = original.split("\n");
    const index = task.line - 1;
    if (!lines[index]?.startsWith(`- [ ] ${id} `)) {
      throw new Error(`Task ${id} changed. Check the task file and try again.`);
    }
    lines[index] = lines[index].replace("- [ ]", "- [x]");
    const updated = lines.join("\n");
    writeFileSync(file, updated);
    try {
      gitText(root, "commit", "--only", "-m", `Finish fleet task ${id}`, "--", task.file);
    } catch (error) {
      if (readFileSync(file, "utf8") === updated) writeFileSync(file, original);
      throw error;
    }
    return true;
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}
