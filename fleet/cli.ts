import { randomUUID } from "node:crypto";
import { delimiter, join, resolve } from "node:path";
import { connect, HcConnectionError, HcError, type Rpc } from "./hc.ts";
import { backlog, finishTask, formatBacklog, readTasks } from "./tasks.ts";
import { git, identify, isBlocked as blocked, State, terminals, type Identity, type Terminal } from "./state.ts";
import { acceptMessage, answer, clean, deliver, envelope, parseMessage, writeOutbox } from "./messages.ts";
import { activeTasks, flushDeliveries, watchdog } from "./watchdog.ts";
import { branch, createWorktree, fleetLock, removeWorktree, taskInstructions, taskFolder, worktreeExists } from "./worktrees.ts";
import { claudeStatus } from "./view-data.ts";
import { fleetView } from "./view.ts";

const roles = ["lead", "builder", "reviewer", "critic"] as const;
type Role = typeof roles[number];
type Agent = { start: string; readOnly?: string };
type Config = {
  roles: Record<Role, string>;
  agents: Record<string, Agent>;
  builders: number;
  stalledMinutes: number;
};

const root = resolve(import.meta.dir, "..");
const isRole = (role: string): role is Role => roles.some((item) => item === role);
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const positiveInt = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export function parseConfig(value: unknown): Config {
  if (!object(value) || !object(value.roles) || !object(value.agents) ||
      !positiveInt(value.builders) || !positiveInt(value.stalledMinutes)) {
    throw new Error("Check roles, agents, builders, and stalledMinutes in fleet.config.json.");
  }
  for (const [name, agent] of Object.entries(value.agents)) {
    if (!object(agent) || !text(agent.start) ||
        (agent.readOnly !== undefined && !text(agent.readOnly))) {
      throw new Error(`Check the commands for agent ${name} in fleet.config.json.`);
    }
  }
  for (const role of roles) {
    const agent = value.roles[role];
    if (!text(agent) || !Object.hasOwn(value.agents, agent)) {
      throw new Error(`Select a configured agent for the ${role} role.`);
    }
  }
  return value as Config;
}

export function validateRole(content: string): string {
  const body = content.trimEnd();
  if (!body.trim() || body.split(/\r?\n/).length > 10) {
    throw new Error("Write between one and ten lines in the role file.");
  }
  return body;
}

export async function sendFirstTask(
  rpc: Rpc, terminal: string, name: string, task: string, caller?: string,
  timing = { now: () => performance.now(), pause: (ms: number) => Bun.sleep(ms) },
) {
  const target = { terminal, caller };
  const deadline = timing.now() + 300_000;
  let quietSince: number | undefined;
  let questionReported = false;
  while (timing.now() < deadline) {
    const current = await rpc<Terminal>("terminal.get", target);
    if (current.state === "finished") throw new Error(`The agent exited. Run hc read ${name}.`);
    if (blocked(current)) {
      quietSince = undefined;
      if (!questionReported) {
        console.error(`The agent has an open question. Run hc attach ${name} to answer it.`);
        questionReported = true;
      }
    } else {
      questionReported = false;
      const state = current.status?.state;
      quietSince = !current.status && !Object.keys(current.records ?? {}).length
        ? quietSince ?? timing.now()
        : undefined;
      if (state === "idle" || state === "done" ||
          (quietSince !== undefined && timing.now() - quietSince >= 5_000)) {
        try {
          await rpc("terminal.send", { ...target, text: task });
        } catch (error) {
          // Herdr Core refuses these sends before it types any text.
          if (!(error instanceof HcError) ||
              (error.kind !== "blocked" && !error.message.includes("its output has not settled"))) {
            throw error;
          }
          await timing.pause(250);
          continue;
        }
        await timing.pause(3_000);
        const after = await rpc<Terminal>("terminal.get", target);
        if (after.state === "live" && !blocked(after) && after.status?.state === "idle" &&
            (after.turn ?? 0) <= (current.turn ?? 0)) {
          await rpc("terminal.keys", { ...target, keys: ["enter"] });
        }
        return;
      }
    }
    await timing.pause(250);
  }
  throw new Error(`The agent did not become ready in five minutes. Run hc attach ${name}.`);
}

function agentPath(): string {
  const path = process.env.PATH ?? "";
  if (process.platform !== "win32" || process.env.MSYSTEM === undefined) return path;
  const git = Bun.spawnSync(["git", "--exec-path"]);
  if (git.exitCode !== 0) throw new Error("Run git --exec-path to check your Git installation.");
  return [resolve(git.stdout.toString().trim(), "../../../cmd"), path].join(delimiter);
}

function setup(config: Config) {
  let ready = true;
  const check = (tool: string, required: boolean, available = Boolean(Bun.which(tool))) => {
    console.log(`${tool} ${available ? "ready" : required ? "missing" : "missing (optional)"}`);
    if (required && !available) ready = false;
  };
  const [major, minor] = Bun.version.split(".").map(Number);
  check("Bun 1.3 or newer", true, major > 1 || (major === 1 && minor >= 3));
  check("git", true);
  check("hc", true);
  const required = new Set(
    Object.values(config.agents).flatMap(({ start, readOnly }) =>
      [start, readOnly].filter(text).map((command) =>
        command.trim().match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/)!.slice(1).find(Boolean)!)),
  );
  for (const tool of new Set(["claude", "codex", "muse", "opencode", "gemini", ...required])) {
    check(tool, required.has(tool));
  }
  if (!ready) process.exitCode = 1;
}

function terminalName(repo: Identity, suffix: string) {
  return `${repo.hash}-${suffix.toLowerCase()}`.slice(0, 32);
}

async function launch(state: State, repo: Identity, role: Role | "watchdog", name: string,
  cwd: string, line: string, task: string, agent: string, caller?: string, feature?: string) {
  return state.rpc<Terminal>("terminal.run", {
    name, cwd, line, outlive_parent: true, no_notify: true,
    env: {
      PATH: agentPath(),
      ...Object.fromEntries(["HC_SESSION", "HC_SOCKET", "XDG_STATE_HOME", "XDG_CONFIG_HOME"]
        .flatMap((key) => process.env[key] ? [[key, process.env[key]]] : [])),
    },
    labels: { fleet: repo.name, role, agent, task, ...(feature ? { branch: feature } : {}) },
    parent: caller, caller,
  });
}

async function stopAgents(state: State, agents: Terminal[]) {
  if (!agents.length) return;
  await state.change((doc) => {
    for (const agent of agents) {
      doc.intentional[agent.address] = true;
      for (const [key, item] of Object.entries(doc.pending)) {
        if (item.to === agent.address) delete doc.pending[key];
      }
    }
  });
  for (const agent of agents) {
    try {
      await state.rpc("terminal.kill", { terminal: agent.address });
    } catch (error) {
      if (!(error instanceof HcError) || !["not_found", "finished"].includes(error.kind ?? "")) throw error;
    }
  }
}

async function startAgent(state: State, repo: Identity, config: Config, role: Role, args: string[], caller?: string) {
  const [first, second, flag, override] = args;
  const taskId = first === "--task" ? second : undefined;
  if (first === "--task") {
    if (!/^(T\d{3,})$/.test(taskId ?? "") || !["builder", "reviewer"].includes(role) ||
        !(args.length === 2 || (args.length === 4 && flag === "--agent" && text(override)))) {
      throw new Error("Use start builder or start reviewer with --task T002 and optional --agent.");
    }
  } else if (args.length !== 1 || !text(first)) throw new Error('Use start <role> "text".');

  const launchResult = await fleetLock(repo, "launch", async () => {
    const agents = await terminals(state.rpc, repo.name, true);
    const live = agents.filter((agent) => agent.state === "live");
    const { value } = await state.read();
    const task = taskId ? (await readTasks(repo.root)).find(({ id }) => id === taskId) : undefined;
    if (taskId && (!task || task.done)) throw new Error(`Task ${taskId} is missing or complete.`);
    const details = task ? await taskInstructions(repo.root, task) : undefined;
    const agent = override ?? details?.agent ?? config.roles[role];
    if (!Object.hasOwn(config.agents, agent)) throw new Error(`Configure agent ${agent} first.`);
    const { start, readOnly } = config.agents[agent];
    const line = role === "reviewer" || role === "critic" ? readOnly ?? start : start;
    const instructions = validateRole(await Bun.file(join(repo.root, "roles", `${role}.md`)).text());
    const name = terminalName(repo, task ? `${task.id}-${role}` : `${role}-${randomUUID().slice(0, 8)}`);
    let cwd = process.cwd();
    let message = first;
    let feature: string | undefined;
    if (task) {
      if (live.some((item) => item.labels?.task === task.id && item.labels?.role === role)) {
        throw new Error(`A ${role} is already running for ${task.id}.`);
      }
      feature = value.tasks[task.id]?.feature ?? branch(repo.root);
      if (role === "builder") {
        if (live.filter((item) => item.labels?.role === "builder").length >= config.builders) {
          throw new Error("The fleet has no free builder slots.");
        }
        const tasks = await readTasks(repo.root);
        const item = backlog(tasks).find((entry) => entry.task.id === task.id);
        if (item?.state !== "ready") throw new Error(`Task ${task.id} is not ready.`);
        cwd = createWorktree(repo, task.id, feature);
      } else {
        cwd = taskFolder(repo, task.id);
        if (!worktreeExists(repo, cwd, task.id)) throw new Error(`Start the builder for ${task.id} first.`);
      }
      message = `${task.id} ${task.title}\n\n${details?.section ?? ""}`;
      if (role === "reviewer") message += `\n\nFeature branch: ${feature}\nReview command: git diff ${feature}...${task.id}`;
      for (const ended of agents.filter((item) => item.name === name && item.state === "finished")) {
        await state.rpc("terminal.rm", { terminal: ended.address });
      }
    } else if (role === "builder" && live.filter((item) => item.labels?.role === "builder").length >= config.builders) {
      throw new Error("The fleet has no free builder slots.");
    }
    const terminal = await launch(state, repo, role, name, cwd, line, task?.id ?? message, agent, caller);
    const body = `${instructions}\n\nTask: ${message}`;
    const watching = live.some((item) => item.labels?.role === "watchdog");
    await state.change((doc) => {
      if (task && role === "builder") {
        doc.tasks[task.id] = { agent, worktree: cwd, feature: feature!, start: Date.now(), startedBy: terminal.address };
      }
      if (caller && role === "reviewer") {
        const builder = live.find((item) => item.labels?.task === task?.id && item.labels?.role === "builder");
        if (builder) doc.reactions[builder.address] = Date.now();
      }
      if (watching) doc.pending[`first-${terminal.address}`] = { to: terminal.address, text: body, caller, first: true };
    });
    return { terminal, name, body, watching };
  });
  const { terminal, name, body, watching } = launchResult;
  console.log(`Started ${name} (${terminal.address}).`);
  if (!watching) await sendFirstTask(state.rpc, terminal.address, name, body, caller);
}

export async function main([command, ...args]: string[]) {
  if (command === "setup" && args.length === 0) {
    return setup(parseConfig(await Bun.file(join(root, "fleet.config.json")).json()));
  }
  const repo = identify(process.cwd());
  if (command === "claude-status" && args.length === 0) return claudeStatus(repo.root);
  if (command === "view") {
    const config = parseConfig(await Bun.file(join(repo.root, "fleet.config.json")).json());
    return fleetView(repo, args, config.stalledMinutes);
  }
  const caller = process.env.HC_TERMINAL_ID || undefined;
  const canQueue = ["pulse", "ask", "report"].includes(command);
  const client = connect(canQueue || ["backlog", "finish"].includes(command), undefined, canQueue ? 1500 : undefined);
  const state = new State(client.call, repo.name);
  try {
    if (command === "backlog" && args.length === 0) {
      const live = await terminals(state.rpc, repo.name).catch((error) => {
        if (error instanceof HcConnectionError) return [];
        throw error;
      });
      console.log(formatBacklog(backlog(await readTasks(repo.root), activeTasks(live))));
      return;
    }
    if (["pulse", "ask", "report"].includes(command)) {
      if (!caller) throw new Error("Run this command inside a fleet terminal.");
      const item = envelope(caller, parseMessage(command, args));
      try {
        const sender = await state.rpc<Terminal>("terminal.get", { terminal: caller });
        const id = await acceptMessage(state, item, sender);
        if (id) console.log(`Recorded ${id}. End your turn so the lead or maintainer can answer.`);
      } catch (error) {
        if (!(error instanceof HcConnectionError)) throw error;
        const cwd = git(process.cwd(), "rev-parse", "--show-toplevel");
        await writeOutbox(cwd, item);
        console.log(command === "ask" ? "Queued the question. End your turn." : "Queued the message.");
      }
      return;
    }
    if (command === "answer" && args.length === 2) {
      const actor = caller ? await state.rpc<Terminal>("terminal.get", { terminal: caller }) : undefined;
      await state.change((doc) => answer(doc, args[0], args[1], actor, repo.name));
      const live = await terminals(state.rpc, repo.name);
      if (!live.some((agent) => agent.labels?.role === "watchdog")) await flushDeliveries(state, repo, live);
      console.log(`Saved the answer to ${args[0]}.`);
      return;
    }
    if (command === "send" && args.length === 2 && text(args[1])) {
      const actor = caller ? await state.rpc<Terminal>("terminal.get", { terminal: caller }) : undefined;
      if (actor?.labels?.fleet !== repo.name || actor.labels?.role !== "lead") {
        throw new Error("Only the lead can send this message.");
      }
      const live = await terminals(state.rpc, repo.name);
      const key = args[0].toLowerCase();
      const target = live.find((item) => item.address === key || item.name === key ||
        (item.labels?.task?.toLowerCase() === key && item.labels?.role === "builder"));
      if (!target) throw new Error("Select a live agent in this fleet.");
      const body = clean(args[1]);
      if (!body) throw new Error("Add text to the send command.");
      const sent = await deliver(state.rpc, { to: target.address, text: body, caller }, target.address);
      if (!sent) throw new Error(`The agent is not ready. Run hc attach ${target.name ?? target.address}.`);
      await state.change((doc) => { doc.reactions[target.address] = Date.now(); });
      return;
    }
    if (command === "finish" && args.length === 1) {
      const [id] = args;
      const changed = await finishTask(repo.root, id);
      try {
        const live = await terminals(state.rpc, repo.name);
        const run = await state.change((doc) => {
          const item = doc.tasks[id];
          if (item) item.end ??= Date.now();
          return item;
        });
        await stopAgents(state, live.filter((agent) => agent.labels?.task === id));
        const preserved = removeWorktree(repo, id, run);
        if (preserved) console.log(`Kept the worktree with uncommitted changes: ${preserved}`);
      } catch (error) {
        if (!(error instanceof HcConnectionError)) throw error;
        console.error("Herdr Core is unavailable. Run finish again to clean up agents and the worktree.");
      }
      console.log(changed ? `Finished ${id}.` : `${id} is already complete.`);
      return;
    }
    if (command === "down" && args.length === 0) {
      const self = await fleetLock(repo, "launch", async () => {
        const live = await terminals(state.rpc, repo.name);
        await stopAgents(state, live.filter((agent) => agent.address !== caller));
        return live.find((agent) => agent.address === caller);
      });
      if (self) await stopAgents(state, [self]);
      console.log("Stopped this fleet.");
      return;
    }
    const config = parseConfig(await Bun.file(join(repo.root, "fleet.config.json")).json());
    if (command === "watchdog" && args.length === 0) {
      const actor = caller ? await state.rpc<Terminal>("terminal.get", { terminal: caller }) : undefined;
      if (actor?.labels?.fleet !== repo.name || actor.labels?.role !== "watchdog") {
        throw new Error("Run bun fleet up to start the watchdog in Herdr Core.");
      }
      for (;;) {
        const connection = connect(true);
        try {
          await watchdog(new State(connection.call, repo.name), repo, config.builders, config.stalledMinutes);
        } catch (error) {
          if (!(error instanceof HcConnectionError)) throw error;
          console.error(error.message);
        } finally {
          connection.close();
        }
        await Bun.sleep(2000);
      }
    }
    if (command === "up" && args.length === 1) {
      if (!/^specs\/[a-zA-Z0-9_-]+$/.test(args[0]) || !await Bun.file(join(repo.root, args[0], "spec.md")).exists()) {
        throw new Error("Select a spec directory such as specs/001-fleet.");
      }
      const feature = branch(repo.root);
      if (feature === "main") throw new Error("Switch to a feature branch before you start the fleet.");
      await fleetLock(repo, "launch", async () => {
        const live = await terminals(state.rpc, repo.name);
        if (!live.some((agent) => agent.labels?.role === "watchdog")) {
          await launch(state, repo, "watchdog", terminalName(repo, "watchdog"),
            repo.root, "bun fleet watchdog", "", "bun", caller);
        }
        if (!live.some((agent) => agent.labels?.role === "lead")) {
          const agent = config.roles.lead;
          const name = terminalName(repo, "lead");
          const instructions = validateRole(await Bun.file(join(repo.root, "roles", "lead.md")).text());
          const lead = await launch(state, repo, "lead", name, repo.root,
            config.agents[agent].start, args[0], agent, caller, feature);
          await state.change((doc) => {
            doc.pending[`first-${lead.address}`] = { to: lead.address, caller, first: true,
              text: `${instructions}\n\nLead the fleet for ${args[0]}. Follow .agents/skills/fleet/SKILL.md.` };
          });
        }
      });
      const actor = caller ? await state.rpc<Terminal>("terminal.get", { terminal: caller }) : undefined;
      client.close();
      return await fleetView(repo, actor?.labels?.role ? ["--once"] : [], config.stalledMinutes);
    }
    if (command === "start" && args[0] && isRole(args[0])) {
      return await startAgent(state, repo, config, args[0], args.slice(1), caller);
    }
    throw new Error("Use setup, start, backlog, finish, pulse, ask, report, send, answer, watchdog, up, down, view, or claude-status.");
  } finally {
    client.close();
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
