import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HcError, type Rpc } from "./hc.ts";
import { acceptMessage, answer, deliver, drainOutboxes, envelope, parseMessage, writeOutbox } from "./messages.ts";
import { State, type FleetState, type Terminal } from "./state.ts";
import { agentStatus, collectNotices } from "./watchdog.ts";

const name = "fleet-test-abcdef0";
function terminal(input: Partial<Terminal> = {}): Terminal {
  return { address: "t1", name: "test-agent", cwd: "/tmp", state: "live", created_ms: 1000,
    labels: { fleet: name, role: "builder", task: "T002" }, ...input };
}

function fixture() {
  let version = 0;
  let value: FleetState | null = null;
  let conflicts = 0;
  const rpc: Rpc = async <T>(method: string, params: Record<string, unknown>) => {
    if (method === "doc.get") return { value: structuredClone(value), version } as T;
    if (params.version !== version) {
      conflicts++;
      throw new HcError("Version changed.", "conflict");
    }
    value = structuredClone(params.value as FleetState);
    version++;
    return { version } as T;
  };
  return { state: new State(rpc, name), conflicts: () => conflicts };
}

test("concurrent writers keep both pulses after a version conflict", async () => {
  const { state, conflicts } = fixture();
  await Promise.all(["t1", "t2"].map((id) => acceptMessage(state,
    envelope(id, parseMessage("pulse", ["test", "Running checks", "--progress", "60"])),
    terminal({ address: id }))));
  const { value } = await state.read();
  expect(Object.keys(value.pulses).sort()).toEqual(["t1", "t2"]);
  expect(value.pulses.t1.progress).toBe(60);
  expect(conflicts()).toBe(1);
});

test("answers resolve option numbers and a maintainer can replace a rule answer", async () => {
  const { state } = fixture();
  const sender = terminal();
  const lead = terminal({ address: "t2", labels: { fleet: name, role: "lead" } });
  const item = envelope(sender.address, parseMessage("ask", ["Proceed?", "--why", "Check direction",
    "--option", "Continue: build", "--option", "Stop: wait"]));
  expect(await acceptMessage(state, item, sender)).toBe("Q1");
  await state.change((doc) => answer(doc, "Q1", "2", lead, name));
  expect((await state.read()).value.questions.Q1.answer).toMatchObject({ text: "Stop: wait", source: "rule" });
  await state.change((doc) => answer(doc, "Q1", "Continue now"));
  const { value } = await state.read();
  expect(value.questions.Q1.answer).toMatchObject({ text: "Continue now", source: "user" });
  expect(value.pending["answer-Q1"].to).toBe("t1");
});

test("only-user questions never go to the lead and reject agent answers", async () => {
  const { state } = fixture();
  const sender = terminal();
  const lead = terminal({ address: "t2", labels: { fleet: name, role: "lead" } });
  const item = envelope(sender.address, parseMessage("ask", ["Proceed?", "--why", "Approval",
    "--option", "Yes", "--option", "No", "--only-user"]));
  await acceptMessage(state, item, sender);
  const { value } = await state.read();
  expect(value.pending).toEqual({});
  expect(() => answer(value, "Q1", "1", lead, name)).toThrow("Only the maintainer");
  expect(() => answer(value, "Q1", "1", sender, name)).toThrow("Only the maintainer");
  expect(answer(value, "Q1", "1").text).toBe("Yes");
});

test("delivery checks blocked records before sending a queued answer", async () => {
  const calls: string[] = [];
  const rpc: Rpc = async <T>(method: string) => {
    calls.push(method);
    return terminal({ status: null, records: { input: { state: "blocked" } } }) as T;
  };
  expect(await deliver(rpc, { to: "t1", text: "Answer" }, "t1")).toBe(false);
  expect(calls).toEqual(["terminal.get"]);
});

test("the outbox accepts an agent only in its own worktree and deduplicates replay", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "fleet-outbox-"));
  const other = await mkdtemp(join(tmpdir(), "fleet-outbox-"));
  try {
    const { state } = fixture();
    const item = envelope("t1", parseMessage("ask", ["Proceed?", "--why", "Check direction",
      "--option", "Continue", "--option", "Wait"]));
    const owner = terminal({ cwd });
    const unrelated = terminal({ cwd: other, address: "t2" });
    await writeOutbox(other, item);
    await drainOutboxes(state, [owner, unrelated]);
    expect((await state.read()).value.questions).toEqual({});
    expect((await readdir(join(other, ".fleet", "outbox"))).some((name) => name.endsWith(".json"))).toBe(true);
    await writeOutbox(cwd, item);
    await drainOutboxes(state, [owner, unrelated]);
    await writeOutbox(cwd, item);
    await drainOutboxes(state, [owner, unrelated]);
    expect(Object.keys((await state.read()).value.questions)).toEqual(["Q1"]);
    expect(await readdir(join(cwd, ".fleet", "outbox"))).toEqual([".gitignore"]);
  } finally {
    await rm(cwd, { force: true, recursive: true });
    await rm(other, { force: true, recursive: true });
  }
});

test("classifies terminal status and suppresses stalls during work by a child", async () => {
  const doc = (await fixture().state.read()).value;
  const now = 15 * 60_000 + 1000;
  const status = (agent: Terminal, others: Terminal[] = []) => agentStatus(agent, others, doc, now, 15);
  expect(status(terminal())).toBe("starting");
  for (const state of ["idle", "done", "blocked", "error"]) {
    expect(status(terminal({ status: { state } }))).toBe(state);
  }
  const working = terminal({ status: { state: "working" } });
  expect(status(working)).toBe("stalled");
  expect(status(working, [terminal({ address: "t2", parent: "t1", status: { state: "working" } })])).toBe("working");
  doc.pulses.t1 = { step: "test", text: "Progress", at: now - 1 };
  expect(status(working)).toBe("working");
  expect(status(terminal({ state: "finished", reason: "holder_lost" }))).toBe("crashed");
  expect(status(terminal({ state: "finished", reason: "exited", exit_code: 3 }))).toBe("crashed");
  expect(status(terminal({ state: "finished", reason: "killed" }))).toBe("crashed");
  expect(status(terminal({ state: "finished", reason: "exited", exit_code: 0 }))).toBe("no-result");
  doc.reports.t1 = now;
  expect(status(terminal({ state: "finished", reason: "exited", exit_code: 0 }))).toBe("finished");
  doc.intentional.t1 = true;
  expect(status(terminal({ state: "finished", reason: "killed" }))).toBe("stopped");
});

test("watchdog announces an occurrence once and can announce a new occurrence", async () => {
  const doc = (await fixture().state.read()).value;
  const lead = terminal({ address: "t2", labels: { fleet: name, role: "lead" } });
  const worker = terminal({ status: { state: "idle" }, status_ms: 1000 });
  collectNotices(doc, [lead, worker], [], 3, 15, 60_999);
  expect(doc.pending).toEqual({});
  collectNotices(doc, [lead, worker], [], 3, 15, 61_000);
  expect(doc.pending["notice-t1"].text).toContain("idle for a minute");
  delete doc.pending["notice-t1"];
  collectNotices(doc, [lead, worker], [], 3, 15, 62_000);
  expect(doc.pending).toEqual({});
  worker.status = { state: "error" };
  worker.status_ms = 63_000;
  collectNotices(doc, [lead, worker], [], 3, 15, 63_000);
  expect(doc.pending["notice-t1"].text).toContain("reported an error");
});
