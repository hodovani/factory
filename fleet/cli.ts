import { randomUUID } from "node:crypto";
import { basename, delimiter, join, resolve } from "node:path";
import { connect, HcError, type Rpc } from "./hc.ts";
import { backlog, finishTask, formatBacklog, readTasks } from "./tasks.ts";

const roles = ["lead", "builder", "reviewer", "critic"] as const;
type Role = typeof roles[number];
type Agent = { start: string; readOnly?: string };
type Config = {
  roles: Record<Role, string>;
  agents: Record<string, Agent>;
  builders: number;
  stalledMinutes: number;
};
type Status = { state: string };
type Terminal = {
  address: string;
  state: string;
  status?: Status | null;
  records?: Record<string, Status>;
  turn?: number;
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

const blocked = (terminal: Terminal) =>
  terminal.status?.state === "blocked" ||
  Object.values(terminal.records ?? {}).some((record) => record.state === "blocked");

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

async function main([command, role, task, ...extra]: string[]) {
  if (command === "backlog" && role === undefined) {
    console.log(formatBacklog(backlog(await readTasks(root))));
    return;
  }
  if (command === "finish" && role !== undefined && task === undefined) {
    console.log(await finishTask(root, role) ? `Finished ${role}.` : `${role} is already complete.`);
    return;
  }
  if (!((command === "setup" && role === undefined) ||
      (command === "start" && isRole(role) && text(task) && extra.length === 0))) {
    throw new Error('Use bun fleet setup, start <role> "text", backlog, or finish <task>.');
  }
  const config = parseConfig(await Bun.file(join(root, "fleet.config.json")).json());
  if (command === "setup") return setup(config);
  if (!isRole(role)) throw new Error("Select a fleet role.");
  const instructions = validateRole(await Bun.file(join(root, "roles", `${role}.md`)).text());
  const agent = config.roles[role];
  const { start, readOnly } = config.agents[agent];
  const line = role === "reviewer" || role === "critic" ? readOnly ?? start : start;
  const fleet = basename(root).toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  const name = `${fleet.slice(0, 14)}-${role}-${randomUUID().slice(0, 8)}`;
  const caller = process.env.HC_TERMINAL_ID || undefined;
  const client = connect();
  try {
    const terminal = await client.call<Terminal>("terminal.run", {
      name, cwd: process.cwd(), line, outlive_parent: true,
      env: { PATH: agentPath() },
      labels: { fleet, role, agent, task },
      parent: caller, caller,
    });
    console.log(`Started ${name} (${terminal.address}).`);
    await sendFirstTask(client.call, terminal.address, name, `${instructions}\n\nTask: ${task}`, caller);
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
