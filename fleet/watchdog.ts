import { randomUUID } from "node:crypto";
import { deliver, drainOutboxes, uncertainDelivery } from "./messages.ts";
import { HcConnectionError } from "./hc.ts";
import { isBlocked, terminals, type Delivery, type FleetState, type Identity, type State, type Terminal } from "./state.ts";
import { backlog, readTasks, type Task } from "./tasks.ts";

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
  for (const [id, delivery] of Object.entries(doc.pending)) {
    if (delivery.to === "@lead" || !uncertainDelivery(delivery, now) || doc.notices[`delivery-${id}`]) continue;
    doc.notices[`delivery-${id}`] = "reported";
    doc.pending[`delivery-notice-${id}`] = { to: "@lead",
      text: `Fleet watchdog: Delivery ${id} needs a person. Open its agent and check the draft.` };
  }
}

const leaseMs = 30_000;

export function claimDelivery(doc: FleetState, owner: string, now: number) {
  if (!Object.keys(doc.pending).length || (doc.deliveryLease && doc.deliveryLease.until > now &&
      doc.deliveryLease.owner !== owner)) return false;
  doc.deliveryLease = { owner, until: now + leaseMs };
  return true;
}

export function sameDelivery(current: Delivery | undefined, expected: Delivery) {
  return current?.to === expected.to && current.text === expected.text &&
    current.caller === expected.caller && current.first === expected.first &&
    current.pasted?.terminal === expected.pasted?.terminal &&
    current.pasted?.turn === expected.pasted?.turn && current.pasted?.at === expected.pasted?.at &&
    current.pasted?.sending === expected.pasted?.sending && current.pasted?.nudged === expected.pasted?.nudged;
}

export async function flushDeliveries(state: State, agents: Terminal[], only?: string) {
  if (!Object.keys((await state.read()).value.pending).length) return;
  const owner = randomUUID();
  if (!await state.change((doc) => claimDelivery(doc, owner, Date.now()))) return;
  const timer = setInterval(() => {
    void state.change((doc) => {
      if (doc.deliveryLease?.owner === owner) doc.deliveryLease.until = Date.now() + leaseMs;
    }).catch(() => {});
  }, leaseMs / 3);
  try {
    const { value } = await state.read();
    const live = agents.filter((agent) => agent.state === "live");
    const lead = live.find((agent) => agent.labels?.role === "lead");
    const pending = Object.entries(value.pending);
    const first = new Set(pending.filter(([, item]) => item.first).map(([, item]) => item.to));
    const waiting = new Set<string>();
    for (const [key, item] of pending) {
      const target = item.to === "@lead" ? lead : live.find((agent) => agent.address === item.to);
      if ((only && key !== only) || !target || waiting.has(target.address) || (!item.first && first.has(target.address))) continue;
      let expected = item;
      try {
        const caller = live.some((agent) => agent.address === item.caller) ? item.caller : undefined;
        const sent = await deliver(state.rpc, { ...item, caller }, target.address, {
          checkpoint: async (paste) => {
            const next = { ...expected, pasted: paste };
            const saved = await state.change((doc) => {
              if (doc.deliveryLease?.owner !== owner || !sameDelivery(doc.pending[key], expected)) return false;
              doc.pending[key] = next;
              return true;
            });
            if (!saved) throw new Error("The queued message changed during delivery.");
            expected = next;
          },
        });
        if (!sent) { waiting.add(target.address); continue; }
        await state.change((doc) => {
          if (doc.deliveryLease?.owner === owner && sameDelivery(doc.pending[key], expected)) delete doc.pending[key];
        });
        if (item.first) first.delete(target.address);
      } catch (error) {
        waiting.add(target.address);
        console.error(`Delivery to ${target.name ?? target.address} is pending. ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    clearInterval(timer);
    await state.change((doc) => {
      if (doc.deliveryLease?.owner === owner) delete doc.deliveryLease;
    });
  }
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
      await flushDeliveries(state, agents);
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
