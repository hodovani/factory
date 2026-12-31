import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connect } from "./hc.ts";
import { identify, State, terminals } from "./state.ts";
import { taskFolder } from "./worktrees.ts";

function run(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(args, { cwd, env: process.env, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString();
}

async function standIn(role: string) {
  const status = (state: string) => process.stdout.write(`\x1b]7501;state=${state}:app=standin\x1b\\`);
  status("idle");
  process.stdin.setRawMode(true);
  let input = "";
  let asked = false;
  for await (const chunk of process.stdin) {
    input += chunk.toString();
    if (role === "builder" && !asked && input.includes("Task: T001")) {
      asked = true;
      status("working");
      run(process.cwd(), "bun", "fleet", "pulse", "check", "Smoke test progress", "--progress", "60");
      run(process.cwd(), "bun", "fleet", "ask", "Continue?", "--why", "Smoke test",
        "--option", "Continue: finish the fixture", "--option", "Stop: leave it open", "--only-user");
      status("idle");
    }
    if (role === "builder" && asked && input.includes("Answer to Q1: Continue")) {
      run(process.cwd(), "bun", "fleet", "report", "Fixture received its answer.");
      status("done");
      input = "";
    }
    if (role === "reviewer" && input.includes("Review command: git diff")) {
      run(process.cwd(), "bun", "fleet", "report", "Fixture review passed.");
      status("done");
      input = "";
    }
  }
}

async function waitFor<T>(check: () => Promise<T | undefined>, label: string): Promise<T> {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result !== undefined) return result;
    await Bun.sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function smoke() {
  const fixture = await mkdtemp(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "fhc-"));
  const root = join(fixture, "repo");
  await mkdir(join(root, "fleet"), { recursive: true });
  // Both the session and its state directories belong only to this test.
  delete process.env.HC_TERMINAL_ID;
  delete process.env.HC_SOCKET;
  process.env.HC_SESSION = "fleet-test";
  process.env.XDG_STATE_HOME = join(fixture, "state");
  process.env.XDG_CONFIG_HOME = join(fixture, "config");
  const source = resolve(import.meta.dir, "..");
  let started = false;
  try {
    await mkdir(process.env.XDG_STATE_HOME, { recursive: true });
    await mkdir(process.env.XDG_CONFIG_HOME, { recursive: true });
    for (const entry of await readdir(join(source, "fleet"), { withFileTypes: true })) {
      if (entry.isFile()) await cp(join(source, "fleet", entry.name), join(root, "fleet", entry.name));
    }
    await cp(join(source, "roles"), join(root, "roles"), { recursive: true });
    const spec = join(root, "specs", "001-smoke");
    await mkdir(spec, { recursive: true });
    await writeFile(join(spec, "spec.md"), "# Smoke test\n");
    await writeFile(join(spec, "tasks.md"),
      "# Smoke tasks\n\n- [ ] T001 Verify the workflow\n\n## T001 Verify the workflow\n\n- Files: result.txt\n- Do: Write a fixture.\n- Check: git status\n");
    await writeFile(join(root, "fleet.config.json"), JSON.stringify({
      roles: { lead: "lead", builder: "builder", reviewer: "reviewer", critic: "lead" },
      agents: Object.fromEntries(["lead", "builder", "reviewer"].map((role) =>
        [role, { start: `bun fleet/smoke-hc.ts agent ${role}` }])),
      builders: 3, stalledMinutes: 15,
    }));
    run(root, "git", "init", "--initial-branch=feature");
    run(root, "git", "config", "user.name", "Fleet test");
    run(root, "git", "config", "user.email", "fleet@example.invalid");
    run(root, "git", "config", "commit.gpgsign", "false");
    run(root, "git", "config", "core.hooksPath", join(root, "no-hooks"));
    run(root, "git", "add", ".");
    run(root, "git", "commit", "-m", "Set up smoke fixture");
    run(root, "hc", "server", "start");
    started = true;
    const repo = identify(root);
    const client = connect();
    const state = new State(client.call, repo.name);
    try {
      const first = run(root, "bun", "fleet", "up", "specs/001-smoke");
      const second = run(root, "bun", "fleet", "up", "specs/001-smoke");
      const live = await terminals(state.rpc, repo.name);
      if (live.length !== 2 || new Set(live.map((terminal) => terminal.labels?.role)).size !== 2) {
        console.error(first.trim(), second.trim(), repo.name, run(root, "hc", "ls", "--all", "--table"));
        throw new Error(`Expected one live lead and one live watchdog. Found ${live.length} live terminals.`);
      }
      run(root, "bun", "fleet", "start", "builder", "--task", "T001");
      const worktree = taskFolder(repo, "T001");
      if (identify(worktree).name !== repo.name) throw new Error("Worktree identity differs from clone identity.");
      const question = await waitFor(async () => {
        const { value } = await state.read();
        return value.questions.Q1 && Object.values(value.pulses).some((pulse) => pulse.progress === 60)
          ? value.questions.Q1 : undefined;
      }, "the builder pulse and question");
      if (!question.onlyUser) throw new Error("The question lost its maintainer-only flag.");
      run(root, "bun", "fleet", "answer", question.id, "1");
      await waitFor(async () => (await state.read()).value.reports[question.from], "the answer delivery");
      await writeFile(join(worktree, "result.txt"), "Smoke test result\n");
      run(worktree, "git", "add", "result.txt");
      run(worktree, "git", "commit", "-m", "Add smoke result");
      run(root, "bun", "fleet", "start", "reviewer", "--task", "T001");
      await waitFor(async () => (await state.read()).value.tasks.T001.review, "the review report");
      run(root, "git", "merge", "--no-ff", "--no-edit", "T001");
      run(root, "bun", "fleet", "finish", "T001");
      if (await Bun.file(join(worktree, "result.txt")).exists()) throw new Error("Finish kept a clean worktree.");
      if (!(await state.read()).value.tasks.T001.end) throw new Error("Finish did not record an end time.");
      if ((await terminals(state.rpc, repo.name)).some((agent) => agent.labels?.task === "T001")) {
        throw new Error("Finish left a task agent running.");
      }
      run(root, "bun", "fleet", "down");
      if ((await terminals(state.rpc, repo.name)).length) throw new Error("Down left a fleet terminal running.");
      console.log("Isolated smoke passed: up twice, start, pulse, ask, answer, report, review, merge, finish, and down.");
    } catch (error) {
      for (const terminal of await terminals(state.rpc, repo.name, true)) {
        console.error(`${terminal.address} ${terminal.labels?.role} ${terminal.state} ${terminal.reason ?? ""} ${terminal.exit_code ?? ""}`);
        console.error(run(root, "hc", "read", "--lines", "0", terminal.address).trim());
      }
      throw error;
    } finally {
      client.close();
    }
  } finally {
    if (started) run(root, "hc", "server", "stop");
    await rm(fixture, { recursive: true, force: true });
  }
}

if (process.argv[2] === "agent") await standIn(process.argv[3]);
else await smoke();
