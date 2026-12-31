import { expect, test } from "bun:test";
import { demoData } from "./view-demo.ts";
import { formatView, safeText } from "./view-format.ts";
import { github, nextCron, parseUsage, pullStatus } from "./view-data.ts";
import { changes, keyAction } from "./view.ts";

test.each([[60, 20], [106, 40], [200, 90]])("fits every line to %i by %i terminal cells", (width, height) => {
  const data = demoData();
  data.repo = "软件 ⚓ 👩‍💻";
  data.state!.pulses.t4.text = "测试 👩‍💻 ⚓";
  const rows = formatView(data, { width, height, color: true, selection: { question: "Q2" } });
  expect(rows).toHaveLength(height);
  expect(rows.every((row) => Bun.stringWidth(row) === width)).toBe(true);
});

test("keeps the selected question and options at small heights", () => {
  const rows = formatView(demoData(), { width: 45, height: 8, selection: { question: "Q2" } });
  const screen = rows.join("\n");
  expect(rows.length).toBeLessThanOrEqual(8);
  expect(screen).toContain("Q2");
  expect(screen).toContain("1 Let requests pass");
  expect(screen).toContain("2 Refuse requests");
  expect(screen).not.toContain("ACTIVITY");
});

test("plain text includes every populated section and attributed answers", () => {
  const data = demoData();
  data.state!.questions.Q2.onlyUser = false;
  const screen = formatView(data, { width: 30, once: true }).join("\n");
  for (const section of ["HEALTH", "FLEET", "BACKLOG", "QUESTIONS", "PULSE", "REVIEW / MERGE", "CRON", "ACTIVITY", "OPEN PRS"]) {
    expect(screen).toContain(section);
  }
  expect(screen).toContain("asks the lead");
  expect(screen).toContain("by the lead");
  expect(screen).not.toContain("\x1b");
  data.schedules = [];
  expect(formatView(data, { width: 100, once: true }).join("\n")).not.toContain("CRON");
});

test("removes controls from text that came from an agent", () => {
  const data = demoData();
  data.state!.pulses.t1.text = "hello\x1b[2J\x07\n世界";
  const result = formatView(data, { width: 106, once: true }).join("\n");
  expect(result).toContain("hello  世界");
  expect(result).not.toContain("\x1b");
  expect(result).not.toContain("\x07");
  expect(safeText("a\u202eb")).toBe("a b");
});

test("maps the live keys and repaints changed or removed lines", () => {
  expect(keyAction({ name: "tab" })).toBe("question");
  expect(keyAction({ name: "tab", shift: true })).toBe("previous-question");
  expect(keyAction({ name: "4" })).toBe(4);
  expect(keyAction({ name: "t" })).toBe("type");
  expect(keyAction({ name: "return" })).toBe("enter");
  expect(keyAction({ name: "up" })).toBe("up");
  expect(keyAction({ name: "down" })).toBe("down");
  expect(keyAction({ name: "\\", ctrl: true })).toBeUndefined();
  expect(keyAction({ name: "q" })).toBe("quit");
  expect(keyAction({ name: "c", ctrl: true })).toBe("quit");
  expect(changes(["one", "two", "three"], ["one", "new"])).toBe("\x1b[2;1H\x1b[2Knew\x1b[3;1H\x1b[2K");
});

test("uses UTC for cron schedules and counts GitHub check results", () => {
  const monday = Date.UTC(2026, 11, 28, 12);
  expect(nextCron("0 2 * * MON-FRI", monday)).toBe(Date.UTC(2026, 11, 29, 2));
  expect(nextCron("15 3 29 FEB *", monday)).toBe(Date.UTC(2028, 1, 29, 3, 15));
  expect(nextCron("invalid", monday)).toBeUndefined();
  expect(pullStatus({ number: 42, title: "Test", headRefName: "T001", statusCheckRollup: [
    { conclusion: "SUCCESS" }, { state: "FAILURE" }, { status: "IN_PROGRESS" },
  ] })).toMatchObject({ number: 42, total: 3, passed: 1, failed: 1 });
});

test("normalizes usage windows even when primary is weekly or secondary is null", () => {
  const weekly = { window_minutes: 10080, used_percent: 8, resets_at: 1700000000 };
  expect(parseUsage({ primary: weekly, secondary: null })).toEqual([
    { windowMinutes: 10080, percent: 8, resets: 1700000000000 },
  ]);
  expect(parseUsage({ primary: weekly, secondary: { window_minutes: 300, used_percent: 31 } })
    .map((item) => item.windowMinutes)).toEqual([300, 10080]);
  expect(parseUsage({ five_hour: { used_percentage: 12 } })[0]).toMatchObject({ windowMinutes: 300, percent: 12 });
});

test("activity switches to local commits when GitHub goes offline and returns on recovery", async () => {
  const data = demoData();
  const root = import.meta.dir;
  const repo = { root, name: "test", common: "", hash: "" };
  let offline = false;
  const at = data.now - 1000;
  const run = async (_root: string, args: string[]) => {
    if (args[1] === "remote") return "origin https://github.com/example/factory.git (fetch)";
    if (args[1] === "log") return String(at / 1000);
    if (offline) throw new Error("Offline");
    return args.includes("merged") ? JSON.stringify([{ mergedAt: new Date(at).toISOString() }])
      : JSON.stringify([{ number: 42, title: "Test", headRefName: "T001" }]);
  };
  await github(repo, data, run, true);
  expect(data.activity).toEqual({ kind: "merged", times: [at] });
  offline = true;
  await github(repo, data, run, true);
  expect(data.activity).toEqual({ kind: "commits", times: [at] });
  expect(data.pulls?.[0].number).toBe(42);
  expect(data.warnings.github).toBe("GitHub data is stale");
  offline = false;
  await github(repo, data, run, true);
  expect(data.activity?.kind).toBe("merged");
  expect(data.warnings.github).toBeUndefined();
});
