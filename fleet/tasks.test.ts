import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backlog, finishTask, formatBacklog, parseTasks, readTasks, recordTaskBase, recordTaskProof } from "./tasks.ts";

const file = "specs/001-test/tasks.md";
const fixture = [
  "# Task list",
  "- [x] T001 Define format",
  "- [ ] T002 [P] Read input (after T001)",
  "- [ ] T003 Write output (after T001, T002)",
  "- [ ] T004 Publish output (after T003) (held: Wait for approval)",
  "- [ ] T005 Add help text",
].join("\r\n");

test("parses task lines and dependency lists with CRLF", () => {
  const tasks = parseTasks([{ file, text: fixture }]);
  expect(tasks).toHaveLength(5);
  expect(tasks[0]).toMatchObject({ done: true, file, line: 2 });
  expect(tasks[1]).toMatchObject({ id: "T002", title: "Read input", parallel: true, after: ["T001"] });
  expect(tasks[3]).toMatchObject({ title: "Publish output", after: ["T003"], held: "Wait for approval" });
});

test("rejects a task ID duplicated across specs with both locations", () => {
  expect(() => parseTasks([
    { file, text: "- [ ] T001 First" },
    { file: "specs/002-test/tasks.md", text: "# Tasks\n- [ ] T001 Second" },
  ])).toThrow("specs/002-test/tasks.md:2 Duplicate T001. First used at specs/001-test/tasks.md:1.");
});

test.each(["T002", "T003"])("rejects a forward or unknown dependency %s", (dependency) => {
  expect(() => parseTasks([{
    file, text: `# Tasks\n- [ ] T001 First (after ${dependency})\n- [ ] T002 Second`,
  }])).toThrow(`${file}:2 Dependency ${dependency} must name an earlier task.`);
});

test("lists ready tasks first and excludes completed and assigned tasks", () => {
  const items = backlog(parseTasks([{ file, text: fixture }]), new Set(["T005"]));
  expect(formatBacklog(items)).toBe([
    "ready  T002  Read input",
    "waiting  T003  Write output (after T002)",
    "held  T004  Publish output (held: Wait for approval)",
  ].join("\n"));
  const all = backlog(parseTasks([{ file, text: fixture }]));
  expect(all.map(({ task }) => task.id)).toEqual(["T002", "T005", "T003", "T004"]);
  expect(formatBacklog([])).toBe("No tasks in the backlog.");
});

async function withRepo(run: (root: string, git: (...args: string[]) => string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "fleet-tasks-"));
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", root, ...args]);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  try {
    git("init", "--initial-branch=feature");
    git("config", "user.name", "Fleet test");
    git("config", "user.email", "fleet@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "core.hooksPath", join(root, "no-hooks"));
    mkdirSync(join(root, "specs", "001-test"), { recursive: true });
    writeFileSync(join(root, file), "- [ ] T001 Try task tracking\n");
    git("add", "--", file);
    git("commit", "-m", "Add tasks");
    await run(root, git);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("finish refuses an empty task branch, an unmerged branch, and a squash merge", async () => {
  await withRepo(async (root, git) => {
    recordTaskBase(root, "T001");
    git("branch", "T001");
    await expect(finishTask(root, "T001")).rejects.toThrow("no commits beyond its saved base");
    git("switch", "T001");
    git("commit", "--allow-empty", "-m", "Complete task work");
    git("switch", "feature");
    await expect(finishTask(root, "T001")).rejects.toThrow("Merge branch T001");
    git("merge", "--squash", "T001");
    git("commit", "--allow-empty", "-m", "Squash task");
    await expect(finishTask(root, "T001")).rejects.toThrow("Merge branch T001");
    expect((await readTasks(root))[0].done).toBe(false);
    expect(git("status", "--short")).toBe("");
  });
});

test("finish commits only the task file after merge and can be repeated", async () => {
  await withRepo(async (root, git) => {
    recordTaskBase(root, "T001");
    git("switch", "-c", "T001");
    writeFileSync(join(root, "work.txt"), "Task result\n");
    git("add", "--", "work.txt");
    git("commit", "-m", "Complete task work");
    git("switch", "feature");
    git("merge", "--no-ff", "--no-edit", "T001");
    const tip = git("rev-parse", "T001");
    await expect(finishTask(root, "T001")).rejects.toThrow("check-task");
    recordTaskProof(root, "T001", "checked", tip);
    await expect(finishTask(root, "T001")).rejects.toThrow("review-task");
    recordTaskProof(root, "T001", "reviewed", tip);
    git("switch", "T001");
    git("commit", "--allow-empty", "-m", "Update the reviewed task");
    git("switch", "feature");
    git("merge", "--no-ff", "--no-edit", "T001");
    await expect(finishTask(root, "T001")).rejects.toThrow("check-task");
    const next = git("rev-parse", "T001");
    recordTaskProof(root, "T001", "checked", next);
    await expect(finishTask(root, "T001")).rejects.toThrow("review-task");
    recordTaskProof(root, "T001", "reviewed", next);
    writeFileSync(join(root, "unrelated.txt"), "Keep staged\n");
    git("add", "--", "unrelated.txt");
    await expect(finishTask(root, "T001", async () => {
      git("branch", "-f", "T001", tip);
    })).rejects.toThrow("changed during completion");
    expect((await readTasks(root))[0].done).toBe(false);
    git("branch", "-f", "T001", next);
    expect(await finishTask(root, "T001")).toBe(true);
    expect((await readTasks(root))[0].done).toBe(true);
    expect(git("diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD")).toBe(file);
    expect(git("diff", "--cached", "--name-only")).toBe("unrelated.txt");
    expect(await finishTask(root, "T001")).toBe(false);
  });
});
