import { statfs } from "node:fs/promises";
import { cpus, freemem, homedir, totalmem } from "node:os";
import { basename, join } from "node:path";
import { connect, type Notification } from "./hc.ts";
import { State, terminals, type FleetState, type Identity, type Terminal } from "./state.ts";
import { readTasks, type Task } from "./tasks.ts";

export type Pull = { number: number; title: string; headRefName: string; passed: number; total: number; failed: number };
export type Schedule = { workflow: string; cron: string; next?: number; last?: number; conclusion?: string };
export type Usage = { windowMinutes: number; percent: number; resets?: number };
export type Metrics = { cpu?: number; cores: number; memory: [number, number]; disk?: [number, number] };
export type ViewData = {
  repo: string; spec?: { name: string; title: string }; now: number; checked?: number;
  metrics?: Metrics; terminals: Terminal[]; state?: FleetState; tasks: Task[];
  pulls?: Pull[]; schedules?: Schedule[];
  activity?: { kind: "merged" | "commits"; times: number[] };
  usage: Partial<Record<"codex" | "claude", Usage[]>>;
  stalledMinutes: number; warnings: Partial<Record<"hc" | "github" | "tasks", string>>;
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export function parseUsage(value: unknown): Usage[] {
  const usage = object(value);
  return [usage.primary, usage.secondary, usage.five_hour, usage.seven_day].flatMap((raw, index) => {
    const item = object(raw);
    const windowMinutes = item.window_minutes ?? [undefined, undefined, 300, 10080][index];
    const percent = item.used_percent ?? item.used_percentage;
    if (typeof windowMinutes !== "number" || !Number.isFinite(windowMinutes) || windowMinutes <= 0 ||
        typeof percent !== "number" || !Number.isFinite(percent)) return [];
    const epoch = item.resets_at;
    const resets = typeof epoch === "number" ? epoch * (epoch < 1e12 ? 1000 : 1)
      : typeof epoch === "string" ? Date.parse(epoch) : undefined;
    return [{ windowMinutes, percent: Math.min(100, Math.max(0, percent)), resets }];
  }).sort((a, b) => a.windowMinutes - b.windowMinutes);
}

export async function claudeStatus(root: string) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const part of process.stdin) {
    const chunk = Buffer.from(part);
    bytes += chunk.length;
    if (bytes > 1_000_000) throw new Error("Claude status input exceeds one megabyte.");
    chunks.push(chunk);
  }
  const raw = object(JSON.parse(Buffer.concat(chunks).toString()));
  await Bun.write(join(root, ".fleet", "claude-usage.json"), JSON.stringify(parseUsage(raw.rate_limits)));
  console.log("Fleet usage saved.");
}

async function codexUsage(): Promise<Usage[]> {
  const path = join(homedir(), ".codex", "sessions");
  try {
    const files = (await Array.fromAsync(new Bun.Glob("**/*.jsonl").scan({ cwd: path }))).sort().reverse().slice(0, 5);
    for (const file of files) {
      const source = Bun.file(join(path, file));
      const tail = await source.slice(Math.max(0, source.size - 1_000_000)).text();
      for (const line of tail.split("\n").reverse()) {
        if (!line.includes('"rate_limits"')) continue;
        try {
          const event = object(JSON.parse(line));
          const limits = parseUsage(object(event.payload).rate_limits ?? event.rate_limits);
          if (limits.length) return limits;
        } catch { /* Skip a partial line. */ }
      }
    }
  } catch { /* No readable local session. */ }
  return [];
}

function cpuTimes() {
  const values = cpus();
  return { cores: values.length,
    idle: values.reduce((total, core) => total + core.times.idle, 0),
    total: values.reduce((total, core) => total + Object.values(core.times).reduce((a, b) => a + b, 0), 0) };
}

type CpuTimes = ReturnType<typeof cpuTimes>;
async function metrics(root: string, previous: CpuTimes) {
  const current = cpuTimes();
  const elapsed = current.total - previous.total;
  const cpu = elapsed > 0 ? 100 * (1 - (current.idle - previous.idle) / elapsed) : undefined;
  const info: Metrics = { cpu, cores: current.cores, memory: [totalmem() - freemem(), totalmem()] };
  try {
    const disk = await statfs(root);
    info.disk = [(disk.blocks - disk.bfree) * disk.bsize, disk.blocks * disk.bsize];
  } catch { /* Some filesystems provide no disk metrics. */ }
  return { info, current };
}

const monthNames = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const weekNames = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

function cronField(field: string, low: number, high: number, names: string[] = []) {
  const parse = (input: string) => {
    const named = names.indexOf(input.toUpperCase());
    if (named >= 0) return named + low;
    return /^\d+$/.test(input) ? Number(input) : NaN;
  };
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const [range, increment, extra] = part.split("/");
    const step = increment === undefined ? 1 : parse(increment);
    const [start, end, extraRange] = range.split("-");
    const first = start === "*" ? low : parse(start);
    const last = start === "*" || (end === undefined && increment !== undefined) ? high
      : end === undefined ? first : parse(end);
    if (extra || extraRange || !Number.isInteger(step) || step < 1 ||
        !(first >= low && last <= high && first <= last)) throw new Error("Invalid cron field.");
    for (let n = first; n <= last; n += step) values.add(n);
  }
  return [...values].sort((a, b) => a - b);
}

export function nextCron(expression: string, now: number): number | undefined {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return;
  try {
    const minutes = cronField(fields[0], 0, 59);
    const hours = cronField(fields[1], 0, 23);
    const days = cronField(fields[2], 1, 31);
    const months = cronField(fields[3], 1, 12, monthNames);
    const weeks = cronField(fields[4], 0, 7, weekNames).map((day) => day % 7);
    const dayAny = fields[2].startsWith("*");
    const weekAny = fields[4].startsWith("*");
    const dayMs = 86_400_000;
    const start = Math.floor(now / dayMs) * dayMs;
    for (let i = 0; i < 366 * 8; i++) {
      const timestamp = start + i * dayMs;
      const date = new Date(timestamp);
      if (!months.includes(date.getUTCMonth() + 1)) continue;
      const day = days.includes(date.getUTCDate());
      const week = weeks.includes(date.getUTCDay());
      if (!(dayAny || weekAny ? day && week : day || week)) continue;
      for (const hour of hours) for (const minute of minutes) {
        const next = timestamp + (hour * 60 + minute) * 60_000;
        if (next > now) return next;
      }
    }
  } catch { /* Still show the cron expression when it cannot be evaluated. */ }
}

async function schedules(root: string, now: number) {
  const result: Schedule[] = [];
  const files = await Array.fromAsync(new Bun.Glob(".github/workflows/*.{yml,yaml}").scan({ cwd: root, dot: true }));
  for (const file of files.sort()) {
    const yaml = await Bun.file(join(root, file)).text();
    for (const match of yaml.matchAll(/^\s*(?:-\s*)?cron\s*:\s*(?:"([^"]+)"|'([^']+)'|([^#\r\n]+))/gm)) {
      const cron = (match[1] ?? match[2] ?? match[3]).trim();
      result.push({ workflow: basename(file), cron, next: nextCron(cron, now) });
    }
  }
  return result;
}

async function command(root: string, args: string[], timeout = 7000) {
  const child = Bun.spawn(args, { cwd: root, stdout: "pipe", stderr: "ignore" });
  const timer = setTimeout(() => child.kill(), timeout);
  try {
    const [text, status] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    if (status !== 0) throw new Error(`${args[0]} could not load fleet data.`);
    return text.trim();
  } finally {
    clearTimeout(timer);
  }
}

export function pullStatus(pr: {
  number: number; title: string; headRefName: string;
  statusCheckRollup?: { status?: string; conclusion?: string; state?: string }[] | null;
}): Pull {
  const checks = pr.statusCheckRollup ?? [];
  const passed = checks.filter((check) =>
    ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(check.conclusion ?? check.state ?? "")).length;
  const failed = checks.filter((check) =>
    ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"]
      .includes(check.conclusion ?? check.state ?? "")).length;
  return { number: pr.number, title: pr.title, headRefName: pr.headRefName, total: checks.length, passed, failed };
}

export async function github(repo: Identity, data: ViewData, run = command, hasGh = Boolean(Bun.which("gh"))) {
  const { now } = data;
  const dayAgo = now - 86_400_000;
  const cron = await schedules(repo.root, now);
  const remotes = await run(repo.root, ["git", "remote", "-v"]);
  const enabled = hasGh && /github\.com(?=[/:])/i.test(remotes);
  let mergedAvailable = false;
  if (enabled) {
    try {
      const [open, merged, runs] = await Promise.all([
        run(repo.root, ["gh", "pr", "list", "--limit", "1000", "--json", "number,title,headRefName,statusCheckRollup"]),
        run(repo.root, ["gh", "pr", "list", "--limit", "1000", "--state", "merged", "--search",
          `merged:>=${new Date(dayAgo).toISOString()}`, "--json", "mergedAt"]),
        cron.length ? run(repo.root, ["gh", "run", "list", "--all", "--event", "schedule", "--limit",
          "100", "--json", "name,workflowName,createdAt,conclusion"]).then(JSON.parse).catch(() => undefined) : undefined,
      ]);
      data.pulls = (JSON.parse(open) as Parameters<typeof pullStatus>[0][]).map(pullStatus);
      data.activity = { kind: "merged", times: (JSON.parse(merged) as { mergedAt: string }[])
        .map((pr) => Date.parse(pr.mergedAt)).filter((at) => at >= dayAgo) };
      mergedAvailable = true;
      for (const schedule of cron) {
        const run = runs?.find((item: { workflowName: string; name: string }) =>
          [item.workflowName, item.name].some((name) => name === schedule.workflow ||
            name?.endsWith?.(`/${schedule.workflow}`)));
        const previous = data.schedules?.find((item) => item.workflow === schedule.workflow);
        schedule.last = run ? Date.parse(run.createdAt) : previous?.last;
        schedule.conclusion = run?.conclusion ?? previous?.conclusion;
      }
      if (cron.length && runs === undefined) data.warnings.github = "GitHub workflow runs unavailable";
      else delete data.warnings.github;
    } catch {
      data.warnings.github = data.pulls ? "GitHub data is stale" : "GitHub unavailable";
    }
  }
  if (!mergedAvailable) {
    const commits = await run(repo.root, ["git", "log", `--since=${new Date(dayAgo).toISOString()}`, "--format=%ct"])
      .catch(() => "");
    data.activity = { kind: "commits", times: commits.split("\n").filter(Boolean).map((time) => Number(time) * 1000) };
  }
  data.schedules = cron;
}

export class ViewSource {
  readonly data: ViewData;
  private lookup = connect(true, undefined, 5000);
  private closed = false;
  private timers: Timer[] = [];
  private streams = new Set<ReturnType<typeof connect>>();
  private previous = cpuTimes();

  constructor(private repo: Identity, stalledMinutes: number, private changed: () => void = () => {}) {
    this.data = { repo: basename(repo.root), now: Date.now(), terminals: [], tasks: [], usage: {},
      stalledMinutes, warnings: {} };
  }

  private notify() {
    if (!this.closed) { this.data.now = Date.now(); this.changed(); }
  }

  private async local() {
    const { info, current } = await metrics(this.repo.root, this.previous);
    this.previous = current;
    this.data.metrics = info;
    try {
      this.data.tasks = await readTasks(this.repo.root);
      delete this.data.warnings.tasks;
    } catch {
      this.data.warnings.tasks = "Task data is stale. Check tasks.md";
    }
    const spec = this.data.terminals.find((agent) => agent.labels?.role === "lead" && agent.state === "live")
      ?.labels?.task;
    const name = spec && /^specs\/[a-zA-Z0-9_-]+$/.test(spec) ? spec
      : this.data.tasks.find((task) => !task.done)?.file.replace(/[/\\]tasks\.md$/, "");
    if (name && name !== this.data.spec?.name) {
      try {
        const title = /^# (.+)$/m.exec(await Bun.file(join(this.repo.root, name, "spec.md")).text())?.[1];
        this.data.spec = { name, title: title ?? basename(name) };
      } catch {
        this.data.spec = undefined;
      }
    }
    const configured = await Bun.file(join(this.repo.root, "fleet.config.json")).json().catch(() => ({}));
    const agents = new Set([...Object.values(configured.roles ?? {}), ...this.data.terminals.map((a) => a.labels?.agent)]);
    if (agents.has("codex")) this.data.usage.codex = await codexUsage();
    if (agents.has("claude")) this.data.usage.claude = await Bun.file(join(this.repo.root, ".fleet", "claude-usage.json"))
      .json().then((items) => Array.isArray(items) ? items as Usage[] : []).catch(() => []);
    this.notify();
  }

  private async readCore(update: "terminal" | "doc" | "both") {
    const rpc = this.lookup.call;
    const [agents, doc] = await Promise.all([
      update !== "doc" ? terminals(rpc, this.repo.name, true) : undefined,
      update !== "terminal" ? new State(rpc, this.repo.name).read() : undefined,
    ]);
    if (agents) this.data.terminals = agents;
    if (doc) this.data.state = doc.value;
    this.data.checked = Date.now();
    delete this.data.warnings.hc;
    this.notify();
  }

  private async coreOnce() {
    try { await this.readCore("both"); }
    catch {
      this.data.warnings.hc = this.data.checked ? "Herdr Core data is stale" : "Herdr Core unavailable";
      this.notify();
    }
  }

  private async refreshGitHub() {
    await github(this.repo, this.data).catch(() => { this.data.warnings.github = "GitHub data unavailable"; });
    this.notify();
  }

  async once() {
    await Promise.all([this.local(), this.coreOnce(), this.refreshGitHub()]);
    return this.data;
  }

  start() {
    void this.local();
    void this.refreshGitHub();
    this.timers.push(setInterval(() => void this.local().catch(() => {}), 5000),
      setInterval(() => void this.refreshGitHub(), 60_000));
    void this.subscribe();
  }

  private async subscribe() {
    while (!this.closed) {
      let dirty = new Set<"doc" | "terminal">();
      let pending: Promise<void> | undefined;
      let failure: (() => void) | undefined;
      let last = Date.now();
      const update = (kind: "doc" | "terminal", event: Notification) => {
        last = Date.now();
        if (event.method === "heartbeat") { this.data.checked = last; this.notify(); return; }
        dirty.add(kind);
        if (!pending) pending = (async () => {
          try {
            while (dirty.size) {
              const next = dirty.size === 2 ? "both" : [...dirty][0];
              dirty = new Set();
              await this.readCore(next);
            }
          } catch { failure?.(); }
          finally { pending = undefined; }
        })();
      };
      const { promise: failed, resolve: fail } = Promise.withResolvers<void>();
      failure = fail;
      const agents = connect(true, (event) => update("terminal", event), 5000);
      const docs = connect(true, (event) => update("doc", event), 5000);
      this.streams = new Set([agents, docs]);
      const heartbeat = setInterval(() => { if (Date.now() - last > 40_000) fail(); }, 5000);
      try {
        const snapshot = await Promise.all([
          agents.call("events.subscribe", { labels: { fleet: this.repo.name } }),
          docs.call("events.subscribe", { docs: [this.repo.name] }),
        ]);
        if (snapshot.length === 2) await this.readCore("both");
        await Promise.race([agents.closed, docs.closed, this.lookup.closed, failed]);
      } catch { /* Keep the last snapshot for the retry. */ }
      finally {
        clearInterval(heartbeat);
        agents.close();
        docs.close();
        await pending;
      }
      if (this.closed) break;
      this.data.warnings.hc = this.data.checked ? "Herdr Core data is stale" : "Herdr Core unavailable";
      this.notify();
      this.lookup.close();
      await Bun.sleep(2000);
      if (!this.closed) this.lookup = connect(true, undefined, 5000);
    }
  }

  close() {
    this.closed = true;
    for (const timer of this.timers) clearInterval(timer);
    for (const stream of this.streams) stream.close();
    this.lookup.close();
  }
}
