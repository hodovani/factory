import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connect } from "./hc.ts";
import { identify, State, terminals } from "./state.ts";
import { ViewSource } from "./view-data.ts";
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
  let assigned = false;
  for await (const chunk of process.stdin) {
    input += chunk.toString();
    if (role === "lead" && !assigned && input.includes("Lead the fleet for")) {
      assigned = true;
      status("working");
      run(process.cwd(), "bun", "fleet", "start", "builder", "--task", "T001");
      status("done");
      input = "";
    }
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
      status("working");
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
    await writeFile(join(root, ".gitignore"), ".fleet/\n");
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
    const observed = new Map<string, number>();
    const view = new ViewSource(repo, 15, () => {
      for (const [id, pulse] of Object.entries(view.data.state?.pulses ?? {})) {
        if (!observed.has(id)) observed.set(id, Date.now() - (pulse.publishedAt ?? pulse.at));
      }
    });
    try {
      const fixtureInput = JSON.stringify({ rate_limits: {
        primary: { window_minutes: 300, used_percent: 24 },
      }, unrelated: "Discard this field" });
      const pipe = Bun.spawnSync(["bun", "fleet", "claude-status"], {
        cwd: root, env: process.env, stdin: Buffer.from(fixtureInput), stdout: "pipe", stderr: "pipe",
      });
      if (pipe.exitCode !== 0) throw new Error(pipe.stderr.toString());
      const usage = await Bun.file(join(root, ".fleet", "claude-usage.json")).json();
      if (JSON.stringify(usage) !== '[{"windowMinutes":300,"percent":24}]') throw new Error("Claude usage pipe returned the wrong data.");
      const first = run(root, "bun", "fleet", "up", "specs/001-smoke");
      const second = run(root, "bun", "fleet", "up", "specs/001-smoke");
      const live = await terminals(state.rpc, repo.name);
      if (live.length !== 2 || new Set(live.map((terminal) => terminal.labels?.role)).size !== 2) {
        console.error(first.trim(), second.trim(), repo.name, run(root, "hc", "ls", "--all", "--table"));
        throw new Error(`Expected one live lead and one live watchdog. Found ${live.length} live terminals.`);
      }
      view.start();
      await waitFor(async () => view.data.checked, "view subscription");
      const worktree = taskFolder(repo, "T001");
      await waitFor(async () => await Bun.file(join(worktree, ".git")).exists() ? true : undefined, "lead task launch");
      if (identify(worktree).name !== repo.name) throw new Error("Worktree identity differs from clone identity.");
      const question = await waitFor(async () => {
        const { value } = await state.read();
        return value.questions.Q1 && Object.values(value.pulses).some((pulse) => pulse.progress === 60)
          ? value.questions.Q1 : undefined;
      }, "the builder pulse and question");
      if (!question.onlyUser) throw new Error("The question lost its maintainer-only flag.");
      const delay = await waitFor(async () => observed.get(question.from), "pulse in the subscribed view");
      if (delay >= 1000) throw new Error(`The stand-in pulse reached the live view after ${delay} ms.`);
      console.log(`Stand-in pulse reached the subscribed view in ${delay} ms.`);
      if (process.argv.includes("--manual")) {
        if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Run the manual check in an interactive terminal.");
        console.log("Press Tab, then 1. Press Down and select the builder, then press Enter. Press Ctrl+\\ to return, then q.");
        const interactive = Bun.spawn(["bun", "fleet", "view"], {
          cwd: root, env: process.env, stdin: "inherit", stdout: "inherit", stderr: "inherit",
        });
        if (await interactive.exited !== 0) throw new Error("The interactive view exited with an error.");
      } else {
        const watchdog = (await terminals(state.rpc, repo.name)).find((terminal) => terminal.labels?.role === "watchdog");
        if (!watchdog) throw new Error("The fixture has no watchdog to restart.");
        await state.rpc("terminal.kill", { terminal: watchdog.address });
        await state.change((doc) => {
          doc.deliveryLease = { owner: "stopped-fixture-watchdog", until: Date.now() + 2500 };
        });
        run(root, "bun", "fleet", "answer", question.id, "1");
        if (!(await state.read()).value.pending[`answer-${question.id}`]) {
          throw new Error("The answer did not stay queued while the watchdog was stopped.");
        }
        run(root, "bun", "fleet", "up", "specs/001-smoke");
        const replacement = (await terminals(state.rpc, repo.name)).find((terminal) => terminal.labels?.role === "watchdog");
        if (!replacement || replacement.address === watchdog.address) throw new Error("The watchdog did not restart.");
      }
      await waitFor(async () => (await state.read()).value.reports[question.from], "the answer delivery");
      await writeFile(join(worktree, "result.txt"), "Smoke test result\n");
      run(worktree, "git", "add", "result.txt");
      run(worktree, "git", "commit", "-m", "Add smoke result");
      run(root, "bun", "fleet", "check-task", "T001");
      run(root, "bun", "fleet", "start", "reviewer", "--task", "T001");
      await waitFor(async () => (await state.read()).value.tasks.T001.review, "the review report");
      run(root, "bun", "fleet", "review-task", "T001", run(worktree, "git", "rev-parse", "HEAD").trim(), "pass");
      run(root, "git", "merge", "--no-ff", "--no-edit", "T001");
      run(root, "bun", "fleet", "finish", "T001");
      if (await Bun.file(join(worktree, "result.txt")).exists()) throw new Error("Finish kept a clean worktree.");
      if (!(await state.read()).value.tasks.T001.end) throw new Error("Finish did not record an end time.");
      if ((await terminals(state.rpc, repo.name)).some((agent) => agent.labels?.task === "T001")) {
        throw new Error("Finish left a task agent running.");
      }
      if (process.argv.includes("--real-pulse")) {
        const agent = await state.rpc<{ address: string }>("terminal.run", {
          name: `${repo.hash}-codex-pulse`, cwd: root, outlive_parent: true, no_notify: true,
          env: Object.fromEntries(["PATH", "HC_SESSION", "XDG_STATE_HOME", "XDG_CONFIG_HOME"]
            .flatMap((key) => process.env[key] ? [[key, process.env[key]]] : [])),
          labels: { fleet: repo.name, role: "builder", agent: "codex" },
          argv: ["codex", "--no-daemon", "-c", "check_for_update_on_startup=false", "exec",
            "--sandbox", "workspace-write",
            'Run exactly this command once: bun fleet pulse check "Live Codex smoke pulse" --progress 60. Wait for the command to exit. If the tool returns a running session ID, poll that session until it exits. Then report the result.'],
        });
        const delay = await waitFor(async () => observed.get(agent.address), "Codex pulse in the subscribed view");
        if (delay >= 1000) throw new Error(`The Codex pulse reached the live view after ${delay} ms.`);
        console.log(`Codex pulse reached the subscribed view in ${delay} ms.`);
      }
      run(root, "bun", "fleet", "down");
      if ((await terminals(state.rpc, repo.name)).length) throw new Error("Down left a fleet terminal running.");
      run(root, "bun", "fleet", "start", "reviewer", "Review command: git diff HEAD");
      const standalone = (await terminals(state.rpc, repo.name)).find((terminal) => terminal.labels?.role === "reviewer");
      if (!standalone || (await state.read()).value.pending[`first-${standalone.address}`]) {
        throw new Error("The stand-alone reviewer did not acknowledge its first task.");
      }
      run(root, "bun", "fleet", "down");
      console.log("Isolated smoke passed: up twice, start, pulse, ask, answer, report, review, merge, finish, and down.");
    } catch (error) {
      for (const terminal of await terminals(state.rpc, repo.name, true)) {
        console.error(`${terminal.address} ${terminal.labels?.role} ${terminal.state} ${terminal.reason ?? ""} ${terminal.exit_code ?? ""}`);
        console.error(run(root, "hc", "read", "--lines", "0", terminal.address).trim());
      }
      throw error;
    } finally {
      view.close();
      client.close();
    }
  } finally {
    if (started) run(root, "hc", "server", "stop");
    await rm(fixture, { recursive: true, force: true });
  }
}

if (process.argv[2] === "agent") await standIn(process.argv[3]);
else await smoke();
