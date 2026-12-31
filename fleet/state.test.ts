import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fleetOperator } from "./cli.ts";
import { HcConnectionError, HcError, type Rpc } from "./hc.ts";
import { acceptMessage, answer, deliver, drainOutboxes, envelope, parseMessage, uncertainDelivery, writeOutbox } from "./messages.ts";
import { State, type Delivery, type FleetState, type Paste, type Terminal } from "./state.ts";
import { agentStatus, claimDelivery, collectNotices, sameDelivery } from "./watchdog.ts";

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

test("a blocked pasted answer resumes with Enter and does not paste twice", async () => {
  const methods: string[] = [];
  const screens = [
    terminal({ turn: 1, status: { state: "idle" } }),
    terminal({ turn: 1, status: { state: "blocked" } }),
    terminal({ turn: 1, status: { state: "idle" } }),
    terminal({ turn: 2, status: { state: "working" } }),
  ];
  const rpc: Rpc = async <T>(method: string) => {
    methods.push(method);
    if (method === "terminal.get") return screens.shift() as T;
    return { started: false } as T;
  };
  const item: Delivery = { to: "t1", text: "Answer" };
  const options = { pause: async () => {}, checkpoint: async (paste: Paste | undefined) => {
    item.pasted = paste;
  } };
  expect(await deliver(rpc, item, "t1", options)).toBe(false);
  expect(item.pasted?.turn).toBe(1);
  expect(await deliver(rpc, item, "t1", options)).toBe(true);
  expect(methods.filter((method) => method === "terminal.send")).toHaveLength(1);
  expect(methods.filter((method) => method === "terminal.keys")).toHaveLength(1);
});

test("a watchdog restart does not resend an uncertain terminal RPC or press Enter blindly", async () => {
  const methods: string[] = [];
  const item: Delivery = { to: "t1", text: "Answer" };
  const rpc: Rpc = async <T>(method: string) => {
    methods.push(method);
    if (method === "terminal.send") throw new HcConnectionError("Connection closed during the send.");
    return terminal({ turn: 1, status: { state: "idle" } }) as T;
  };
  await expect(deliver(rpc, item, "t1", { checkpoint: async (paste) => { item.pasted = paste; } }))
    .rejects.toThrow("Connection closed");
  expect(item.pasted?.sending).toBe(true);
  expect(await deliver(rpc, item, "t1")).toBe(false);
  expect(uncertainDelivery(item, Date.now() + 16_000)).toBe(true);
  expect(methods).toEqual(["terminal.get", "terminal.send", "terminal.get"]);
});

test("a replacement watchdog can claim delivery after an abandoned lease expires", async () => {
  const { value } = await fixture().state.read();
  value.pending.answer = { to: "t1", text: "Pending answer" };
  expect(claimDelivery(value, "stopped", 100)).toBe(true);
  expect(claimDelivery(value, "replacement", 101)).toBe(false);
  expect(claimDelivery(value, "replacement", 30_101)).toBe(true);
  expect(value.pending.answer.text).toBe("Pending answer");
});

test("delivery checkpoints survive Herdr Core reordering document fields", () => {
  const saved = { to: "t1", text: "Answer", pasted: { terminal: "t1", turn: 1, at: 100 } };
  const fromCore = { pasted: { at: 100, terminal: "t1", turn: 1 }, text: "Answer", to: "t1" };
  expect(sameDelivery(fromCore, saved)).toBe(true);
  expect(sameDelivery({ ...fromCore, pasted: { ...fromCore.pasted, nudged: true } }, saved)).toBe(false);
});

test("a sandboxed lead gets a native approval instruction and an authorized lead can retry", async () => {
  const denied: Rpc = async () => { throw new HcConnectionError("Connection closed."); };
  await expect(fleetOperator(denied, name, "t1")).rejects.toThrow("Request approval in Codex");
  const allowed: Rpc = async <T>() => terminal({ labels: { fleet: name, role: "lead" } }) as T;
  expect((await fleetOperator(allowed, name, "t1", true))?.address).toBe("t1");
  const builder: Rpc = async <T>() => terminal() as T;
  await expect(fleetOperator(builder, name, "t1")).rejects.toThrow("Only the lead or maintainer");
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
