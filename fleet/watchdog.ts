import { deliver, drainOutboxes } from "./messages.ts";
import { HcConnectionError } from "./hc.ts";
import { isBlocked, terminals, type FleetState, type Identity, type State, type Terminal } from "./state.ts";
import { backlog, readTasks, type Task } from "./tasks.ts";
import { fleetLock } from "./worktrees.ts";

export function activeTasks(agents: Terminal[]) {
  return new Set(agents.filter((agent) => agent.state === "live" &&
    ["builder", "reviewer"].includes(agent.labels?.role ?? "")).map((agent) => agent.labels?.task ?? ""));
}

export function agentStatus(
  agent: Terminal, agents: Terminal[], doc: FleetState, now: number, stalledMinutes: number,
  completed: ReadonlySet<string> = new Set(),
): string {
  if (doc.intentional[agent.address]) return "stopped";
  if (agent.state === "finished") {
    if (agent.reason !== "exited" || agent.exit_code !== 0) return "crashed";
    return completed.has(agent.labels?.task ?? "") || doc.reports[agent.address] ? "finished" : "no-result";
  }
  if (isBlocked(agent)) return "blocked";
  const status = agent.status?.state ?? "starting";
  const lastChange = Math.max(agent.status_ms ?? agent.created_ms, doc.pulses[agent.address]?.at ?? 0);
  if (status === "working" && now - lastChange >= stalledMinutes * 60_000 &&
      !agents.some((child) => child.parent === agent.address && child.state === "live" &&
        child.status?.state === "working" && !isBlocked(child))) return "stalled";
  return status;
}

const noticeText: Record<string, string> = {
  crashed: "crashed",
  error: "reported an error",
  stalled: "stalled",
  "no-result": "exited without a result",
  idle: "has been idle for a minute",
  done: "completed a turn and has waited a minute",
  blocked: "needs a person. Open it with hc attach",
};

export function collectNotices(doc: FleetState, agents: Terminal[], tasks: Task[], limit: number,
  stalledMinutes: number, now: number) {
  const lead = agents.find((agent) => agent.state === "live" && agent.labels?.role === "lead");
  if (!lead) return;
  const completed = new Set(tasks.filter((task) => task.done).map((task) => task.id));
  for (const agent of agents) {
    if (["watchdog", "lead"].includes(agent.labels?.role ?? "")) continue;
    const status = agentStatus(agent, agents, doc, now, stalledMinutes, completed);
    const lastChange = agent.status_ms ?? agent.created_ms;
    const idle = status === "idle" || status === "done";
    const waiting = Object.values(doc.questions).some((q) => q.from === agent.address && !q.answer);
    const notify = Object.hasOwn(noticeText, status) && (!idle ||
      (!waiting && now - lastChange >= 60_000 && (doc.reactions[agent.address] ?? 0) < lastChange));
    const key = `notice-${agent.address}`;
    const occurrence = notify ? `${status}-${agent.turn ?? 0}-${lastChange}` : "";
    if (doc.notices[key] === occurrence) continue;
    doc.notices[key] = occurrence;
    if (!notify) { delete doc.pending[key]; continue; }
    const label = agent.name ?? agent.address;
    const description = status === "blocked" ? `${noticeText[status]} ${label}.` : `${noticeText[status]}.`;
    doc.pending[key] = { to: "@lead", text: `Fleet watchdog: ${label} ${description}` };
  }
  const builders = agents.filter((agent) => agent.state === "live" && agent.labels?.role === "builder").length;
  const ready = backlog(tasks, activeTasks(agents)).filter((item) => item.state === "ready").map(({ task }) => task.id);
  const signature = builders < limit ? ready.join(", ") : "";
  if (doc.notices.ready !== signature) {
    doc.notices.ready = signature;
    if (signature) doc.pending.ready = { to: "@lead", text: `Fleet watchdog: A builder slot is free. Ready tasks: ${signature}.` };
    else delete doc.pending.ready;
  }
}

export async function flushDeliveries(state: State, repo: Identity, agents: Terminal[]) {
  await fleetLock(repo, "delivery", async () => {
    const { value } = await state.read();
    const live = agents.filter((agent) => agent.state === "live");
    const lead = live.find((agent) => agent.labels?.role === "lead");
    const pending = Object.entries(value.pending);
    const first = new Set(pending.filter(([, item]) => item.first).map(([, item]) => item.to));
    for (const [key, item] of pending) {
      const target = item.to === "@lead" ? lead : live.find((agent) => agent.address === item.to);
      if (!target || (!item.first && first.has(target.address))) continue;
      try {
        const caller = live.some((agent) => agent.address === item.caller) ? item.caller : undefined;
        if (!await deliver(state.rpc, { ...item, caller }, target.address)) continue;
        await state.change((doc) => {
          if (JSON.stringify(doc.pending[key]) === JSON.stringify(item)) delete doc.pending[key];
        });
        if (item.first) first.delete(target.address);
      } catch (error) {
        console.error(`Delivery to ${target.name ?? target.address} is pending. ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });
}

export async function watchdog(state: State, repo: Identity, builders: number, stalledMinutes: number) {
  let lastError = "";
  for (;;) {
    try {
      const agents = await terminals(state.rpc, state.name, true);
      await drainOutboxes(state, agents.filter((agent) => agent.labels?.role !== "watchdog"));
      const tasks = await readTasks(repo.root);
      await state.change((doc) => {
        for (const agent of agents) {
          const task = doc.tasks[agent.labels?.task ?? ""];
          if (agent.state === "finished" && task?.startedBy === agent.address) task.end ??= Date.now();
        }
        collectNotices(doc, agents, tasks, builders, stalledMinutes, Date.now());
      });
      await flushDeliveries(state, repo, agents);
      lastError = "";
    } catch (error) {
      if (error instanceof HcConnectionError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (message !== lastError) console.error(message);
      lastError = message;
    }
    await Bun.sleep(1000);
  }
}
