import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import { HcError, type Rpc } from "./hc.ts";

export function git(root: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "-C", root, ...args], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString().trim() || "Git command failed.");
  return result.stdout.toString().trim();
}

export function identify(cwd: string) {
  const common = realpathSync(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  const root = dirname(common);
  const slug = basename(root).toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  const hash = createHash("sha256").update(common).digest("hex").slice(0, 7);
  return { root, common, hash, name: `fleet-${slug.slice(0, 17)}-${hash}` };
}

export type Identity = ReturnType<typeof identify>;
type Status = { state: string };
export type Terminal = {
  address: string;
  name?: string;
  cwd: string;
  state: string;
  reason?: string;
  exit_code?: number | null;
  status?: Status | null;
  status_ms?: number | null;
  created_ms: number;
  records?: Record<string, Status>;
  turn?: number;
  parent?: string | null;
  labels?: Record<string, string>;
};

export const isBlocked = (terminal: Terminal) => terminal.status?.state === "blocked" ||
  Object.values(terminal.records ?? {}).some((record) => record.state === "blocked");

export async function terminals(rpc: Rpc, fleet: string, all = false) {
  const result = await rpc<{ terminals: Terminal[] }>("terminal.list", { labels: { fleet }, all });
  return result.terminals.filter((terminal) => terminal.labels?.fleet === fleet);
}

export type Pulse = { step: string; text: string; progress?: number; at: number; publishedAt?: number };
export type Question = {
  id: string; from: string; name: string; text: string; why: string; options: string[];
  onlyUser: boolean; at: number; answer?: { text: string; source: "rule" | "user"; at: number };
};
export type Paste = { terminal: string; turn: number; at: number; sending?: boolean; nudged?: boolean };
export type Delivery = { to: string; text: string; caller?: string; first?: boolean; pasted?: Paste };
export type TaskRun = {
  agent: string; start: number; end?: number; review?: string; worktree: string;
  feature: string; startedBy?: string;
};
export type FleetState = {
  pulses: Record<string, Pulse>;
  questions: Record<string, Question>;
  nextQuestion: number;
  tasks: Record<string, TaskRun>;
  pending: Record<string, Delivery>;
  seen: Record<string, boolean>;
  notices: Record<string, string>;
  intentional: Record<string, boolean>;
  reactions: Record<string, number>;
  reports: Record<string, number>;
  deliveryLease?: { owner: string; until: number };
};

const empty = (): FleetState => ({
  pulses: {}, questions: {}, nextQuestion: 1, tasks: {}, pending: {}, seen: {},
  notices: {}, intentional: {}, reactions: {}, reports: {},
});

export class State {
  constructor(readonly rpc: Rpc, readonly name: string) {}

  async read() {
    const { value, version } = await this.rpc<{ value: Partial<FleetState> | null; version: number }>(
      "doc.get", { name: this.name },
    );
    return { value: { ...empty(), ...value }, version };
  }

  async change<T>(update: (state: FleetState) => T): Promise<T> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const { value, version } = await this.read();
      const previous = JSON.stringify(value);
      const result = update(value);
      if (JSON.stringify(value) === previous) return result;
      try {
        await this.rpc("doc.set", { name: this.name, value, version });
        return result;
      } catch (error) {
        if (!(error instanceof HcError) || error.kind !== "conflict") throw error;
        await Bun.sleep(Math.min(5 * (attempt + 1), 50));
      }
    }
    throw new Error("Fleet state changed too often. Try the command again.");
  }
}
