import type { FleetState, Terminal } from "./state.ts";
import type { ViewData } from "./view-data.ts";

export function demoData(): ViewData {
  const now = new Date("2026-12-30T14:32:00Z").getTime();
  const ago = (minutes: number) => now - minutes * 60_000;
  const file = "specs/002-rate-limit/tasks.md";
  const tasks = ["Agree on request limits", "Count requests", "Check the header", "Return error 429",
    "Show the limit in the docs", "Load test", "Mail customers", "Check shared counters",
    "Measure latency"].map((title, index) => {
    const id = `T00${index + 1}`;
    return { id, title, done: index === 0, parallel: false,
      after: index === 5 ? ["T003", "T004"] : index === 8 ? ["T008"] : [],
      held: index === 6 ? "The maintainer decides the date" : undefined, file, line: index + 1 };
  });
  const terminal = (address: string, name: string, role: string, agent: string, task: string, state: string,
    since: number): Terminal => ({
    address, name, cwd: "/demo/my-app", state: "live", status: { state }, status_ms: ago(since),
    created_ms: ago(since), labels: { role, agent, task },
  });
  const terminals = [
    { ...terminal("t1", "lead", "lead", "claude", "specs/002-rate-limit", "working", 2),
      labels: { role: "lead", agent: "claude", task: "specs/002-rate-limit", branch: "rate-limit" } },
    terminal("t2", "t003", "builder", "claude", "T003", "idle", 4),
    terminal("t3", "t004", "builder", "claude", "T004", "blocked", 3),
    terminal("t4", "t002", "builder", "codex", "T002", "working", 6),
    terminal("t5", "t008", "builder", "muse", "T008", "working", 17),
    terminal("t6", "t003-reviewer", "reviewer", "codex", "T003", "idle", 1),
    terminal("t7", "watchdog", "watchdog", "bun", "", "working", 30),
  ];
  terminals[3].parent = "t1";
  const state: FleetState = {
    nextQuestion: 3, pending: {}, intentional: {}, notices: {}, seen: {}, reactions: {}, reports: {},
    questions: {
      Q2: { id: "Q2", from: "t2", name: "t003", at: ago(4), text: "What happens when the counter store is down?",
        why: "The store can time out.", onlyUser: true, options: ["Let requests pass", "Refuse requests"] },
      Q1: { id: "Q1", from: "t4", name: "t002", at: ago(22), text: "Name of the key", why: "Use one key format.",
        onlyUser: false, options: ["limit:<key>", "count:<key>"],
        answer: { source: "rule", at: ago(20), text: "limit:<key>" } },
    },
    pulses: {
      t1: { step: "wait", text: "Check the task branches", at: ago(2) },
      t2: { step: "build", text: "Check the response header", progress: 40, at: ago(4) },
      t3: { step: "test", text: "Verify the error format", progress: 80, at: ago(3) },
      t4: { step: "test", text: "Counter resets after one minute", progress: 60, at: ago(6) },
      t5: { step: "build", text: "Count across servers", progress: 20, at: ago(17) },
    },
    tasks: {
      T003: { agent: "claude", start: ago(8), feature: "rate-limit", worktree: "/demo/my-app-t003",
        review: "Checks the header" },
    },
  };
  return {
    repo: "my-app", spec: { name: "specs/002-rate-limit", title: "Limit requests per API key" },
    now, checked: now - 6000, metrics: { cpu: 31, cores: 16, memory: [39.7e9, 64e9], disk: [740e9, 950e9] },
    terminals, state, tasks, stalledMinutes: 15, warnings: {},
    usage: { codex: [], claude: [{ windowMinutes: 300, percent: 24, resets: now + 120 * 60_000 },
      { windowMinutes: 10080, percent: 41, resets: now + 2500 * 60_000 }] },
    schedules: [{ workflow: "Nightly load test", cron: "0 2 * * *", next: now + 687 * 60_000,
      last: ago(720), conclusion: "success" }],
    activity: { kind: "merged", times: [25, 30, 45, 80, 90, 150, 210, 220, 520, 800, 1270].map(ago) },
    pulls: [
      { number: 12, title: "Add per-key limits", headRefName: "rate-limit", passed: 5, total: 7, failed: 0 },
      { number: 13, title: "Return error 429", headRefName: "T004", passed: 6, total: 7, failed: 1 },
      { number: 14, title: "Count requests", headRefName: "T002", passed: 4, total: 7, failed: 0 },
    ],
  };
}
