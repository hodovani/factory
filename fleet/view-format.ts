import { basename } from "node:path";
import { isBlocked, type Question, type Terminal } from "./state.ts";
import { backlog } from "./tasks.ts";
import { activeTasks, agentStatus } from "./watchdog.ts";
import { uncertainDelivery } from "./messages.ts";
import type { Pull, Usage, ViewData } from "./view-data.ts";

type Color = "gray" | "yellow" | "red" | "green" | "blue" | "magenta" | "bold" | "heading";
type Part = { text: string; color?: Color };
type Row = { parts: Part[]; pinned?: boolean };
type Section = { title: string; note: string; rows: Row[]; priority: number };
export type Selection = { question?: string; agent?: string };

const ansi: Record<Color, number | string> = {
  gray: 90, yellow: 33, red: 31, green: 32, blue: 34, magenta: 35, bold: 1, heading: "1;33",
};
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const P = (text: string, color?: Color): Part => ({ text, color });
const R = (...parts: Part[]): Row => ({ parts });

export function safeText(text: string) {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\u2028\u2029]/g, " ")
    .trimEnd();
}

function fitted(parts: Part[], width: number, style: boolean) {
  const cleaned = parts.map(({ text, color }) => ({ text: safeText(text) + (/ $/.test(text) ? " " : ""), color }));
  const needsTrim = cleaned.reduce((size, part) => size + Bun.stringWidth(part.text), 0) > width;
  const limit = width - (needsTrim && width > 0 ? 1 : 0);
  let result = "";
  let cells = 0;
  let full = false;
  for (const { text, color } of cleaned) {
    let slice = "";
    for (const { segment } of segmenter.segment(text)) {
      const length = Bun.stringWidth(segment);
      if (cells + length > limit) { full = true; break; }
      slice += segment;
      cells += length;
    }
    if (slice) result += color && style ? `\x1b[${ansi[color]}m${slice}\x1b[0m` : slice;
    if (full) break;
  }
  if (needsTrim && width > 0) { result += "…"; cells++; }
  return result + " ".repeat(Math.max(0, width - cells));
}

const bar = (value: number, size = 6) => {
  const n = Math.round(Math.max(0, Math.min(100, value)) * size / 100);
  return "█".repeat(n) + "░".repeat(size - n);
};
const pc = (value: number) => `${Math.round(value)}%`;
const gb = (value: number) => (value / 1e9).toFixed(value < 100e9 ? 1 : 0);
const duration = (ms: number) => {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
    : minutes ? `${minutes}m` : `${Math.floor(Math.max(0, ms) / 1000)}s`;
};
const clock = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const usageLabel = ({ windowMinutes, percent, resets }: Usage) => {
  const window = windowMinutes === 10080 ? "week" : windowMinutes % 60 === 0
    ? `${windowMinutes / 60}h` : `${windowMinutes}m`;
  const reset = resets && Number.isFinite(resets) ? new Date(resets).toLocaleString("en-GB", {
    weekday: "short", hour: "2-digit", minute: "2-digit",
  }) : "";
  return `${window} ${pc(percent)}${reset ? ` (${reset})` : ""}`;
};

function metrics(data: ViewData) {
  if (!data.metrics) return;
  const { cpu, cores, memory: [ram, total], disk } = data.metrics;
  const memory = total ? 100 * ram / total : 0;
  const diskText = disk?.[1] ? `   disk ${gb(disk[0])}/${gb(disk[1])} GB ${pc(100 * disk[0] / disk[1])}` : "";
  return R(P(`cpu ${cpu === undefined ? "—" : `${bar(cpu)} ${pc(cpu)}`} ${cores} cores   ram ${bar(memory)} ${gb(ram)}/${gb(total)} GB${diskText}`));
}

function prParts(pr: Pull): Part[] {
  const icon = pr.failed ? "✗" : pr.total && pr.passed === pr.total ? "✓" : "•";
  return [P(`#${pr.number} `, "blue"),
    P(`${icon}${pr.total ? ` CI ${pr.passed}/${pr.total}` : ""}${pr.failed ? `, ${pr.failed} failed` : ""}`, pr.failed ? "red" : undefined)];
}

const symbol: Record<string, string> = {
  working: "⠋", starting: "◌", blocked: "!", error: "!", crashed: "✗",
  stalled: "~", done: "✓", idle: "·", "no-result": "!", finished: "✓", stopped: "·",
};
const problem = new Set(["error", "crashed", "stalled", "no-result"]);
export const openQuestions = (data: ViewData) => Object.values(data.state?.questions ?? {}).filter((q) => !q.answer);
export const attachable = (data: ViewData) => data.terminals
  .filter((agent) => agent.state === "live" && agent.labels?.role !== "watchdog");

function sections(data: ViewData, selected: Selection): Section[] {
  const { now, state, terminals, tasks, pulls } = data;
  const live = attachable(data);
  const relevant = terminals.filter((agent) => agent.labels?.role !== "watchdog");
  const statusOf = (agent: Terminal) => state
    ? agentStatus(agent, terminals, state, now, data.stalledMinutes, new Set(tasks.filter((task) => task.done).map((task) => task.id)))
    : agent.status?.state ?? agent.state;
  const shown = relevant.filter((agent) => agent.state === "live" || problem.has(statusOf(agent)));
  const allQuestions = Object.values(state?.questions ?? {});
  const open = openQuestions(data);
  const asksUser = (question: Question) => question.onlyUser ||
    relevant.some((agent) => agent.address === question.from && agent.labels?.role === "lead");
  const sectionList: Section[] = [];
  const add = (title: string, note: string, rows: Row[], priority: number) => {
    if (rows.length) sectionList.push({ title, note, rows, priority });
  };
  const health = Object.values(data.warnings).map((warning) => R(P(warning, "red")));
  for (const [id, delivery] of Object.entries(state?.pending ?? {})) {
    if (uncertainDelivery(delivery, now)) health.push(R(P(`Delivery ${id} needs a person. Check the agent's draft.`, "yellow")));
  }
  const counts = (kind: string) => relevant.filter((agent) => statusOf(agent) === kind).length;
  const watchdog = terminals.some((agent) => agent.state === "live" && agent.labels?.role === "watchdog");
  if (state || data.checked) health.push(R(P(`${counts("crashed")} crashed · ${counts("stalled")} stalled · watchdog ${watchdog ? "on" : "off"}`)));
  for (const provider of ["codex", "claude"] as const) {
    const usage = data.usage[provider];
    if (usage) health.push(R(P(`${provider} · ${usage.length ? usage.map(usageLabel).join(" · ") : "unknown"}`)));
  }
  add("HEALTH", data.checked ? `checked ${duration(now - data.checked)} ago` : "", health, 80);

  const done = tasks.filter((task) => task.done).length;
  const fleet: Row[] = data.spec ? [R(P(`◆ ${basename(data.spec.name)} · `, "green"), P(`${data.spec.title} · ${done}/${tasks.length} tasks`))] : [];
  const branchPull = (agent: Terminal) => {
    const task = agent.labels?.task;
    const branch = task && state?.tasks[task]?.feature;
    const label = agent.labels?.role === "lead" ? agent.labels?.branch ?? branch : task;
    return pulls?.find((pr) => pr.headRefName === label);
  };
  for (const agent of shown) {
    const status = statusOf(agent);
    const question = open.find((q) => q.from === agent.address);
    const pulse = state?.pulses[agent.address];
    const pr = branchPull(agent);
    const detail = question ? asksUser(question) ? "asks you" : "asks the lead"
      : status === "blocked" ? "needs you" : status === "working" && pulse ? pulse.step : status;
    const what = agent.labels?.role === "lead" ? agent.labels?.branch ?? "" : agent.labels?.task ?? "";
    const marker = selected.agent === agent.address ? "›" : symbol[status] ?? "·";
    fleet.push(R(P(`${marker} `, question || status === "blocked" ? "yellow" : problem.has(status) ? "red" : "gray"),
      P(`${agent.name ?? agent.address} `, "bold"), P(`${agent.labels?.agent ?? ""} `),
      P(`${what} `, "green"), ...(pr ? [...prParts(pr), P(" ")] : []),
      ...(pulse?.progress === undefined ? [] : [P(`${bar(pulse.progress, 8)} ${pc(pulse.progress)} `)]),
      P(`${detail} `, question || status === "blocked" ? "yellow" : problem.has(status) ? "red" : undefined),
      P(duration(now - (question?.at ?? pulse?.at ?? agent.status_ms ?? agent.created_ms)), "gray")));
  }
  const needs = new Set([...open.filter(asksUser).map((q) => q.from), ...live.filter(isBlocked).map((agent) => agent.address)]);
  add("⚓ FLEET", `${live.length} active · ${needs.size} need you · ${done}/${tasks.length} done · ${clock(now)}`, fleet, 90);

  const todo = backlog(tasks, activeTasks(terminals));
  add("BACKLOG", ["ready", "waiting", "held"].map((kind) =>
    `${todo.filter((item) => item.state === kind).length} ${kind}`).join(" · "),
  todo.map((item) => R(P(`${item.state}  ${item.task.id} `, item.state === "held" ? "yellow" : "gray"),
    P(item.task.title), P(item.state === "waiting" ? ` · waits for ${item.waitingFor.join(", ")}`
      : item.state === "held" ? ` · ${item.reason}` : "", "gray"))), 70);

  const selectedQuestion = open.find((q) => q.id === selected.question);
  const ordered = selectedQuestion ? [selectedQuestion, ...allQuestions.filter((q) => q !== selectedQuestion)] : allQuestions;
  const questions = ordered.flatMap((question) => {
    const answered = question.answer;
    const pinned = question === selectedQuestion;
    const rows = [R(P(`${answered ? "✓" : pinned ? "◆" : "◇"} ${question.id} · ${question.name} · `, answered ? "gray" : "yellow"),
      P(question.text), ...(answered ? [P(` · ${answered.text}${answered.source === "rule" ? " · by the lead" : ""}`, "gray")]
        : [P(asksUser(question) ? " · asks you" : " · asks the lead", "yellow")]))];
    if (!answered) rows.push(...question.options.map((option, index) =>
      R(P(`    ${index + 1} `, "yellow"), P(option), ...(index === 0 ? [P(" · recommended", "gray")] : []))));
    return rows.map((row) => ({ ...row, pinned }));
  });
  const byLead = allQuestions.filter((q) => q.answer?.source === "rule" && now - q.answer.at <= 86_400_000).length;
  add("QUESTIONS Tab", `${open.length} open · ${allQuestions.length - open.length} answered · ${byLead} by the lead in 24 h`, questions, 100);

  add("PULSE", "latest from each agent", Object.entries(state?.pulses ?? {}).map(([id, pulse]) =>
    R(P(`${relevant.find((agent) => agent.address === id)?.name ?? id} `, "bold"), P(`› [${pulse.step}] `, "gray"), P(pulse.text))), 60);
  const reviews = shown.filter((agent) => agent.labels?.role === "reviewer").map((agent) =>
    R(P(`${statusOf(agent)} `, "gray"), P(`${agent.name ?? agent.address} `, "bold"),
      P(`${agent.labels?.agent ?? ""} reviews ${agent.labels?.task ?? ""}`)));
  for (const item of tasks.filter((task) => !task.done)) {
    const run = state?.tasks[item.id];
    if (run?.review) reviews.push(R(P(`${item.id} review · `, "green"), P(run.review)));
    else if (terminals.some((a) => a.labels?.task === item.id && a.labels?.role === "builder" &&
        state?.reports[a.address]) && !shown.some((a) => a.labels?.task === item.id && a.labels?.role === "reviewer")) {
      reviews.push(R(P(`${item.id} waits for review`, "yellow")));
    }
  }
  add("REVIEW / MERGE", "", reviews, 55);
  const cron = data.schedules ?? [];
  const times = cron.flatMap((entry) => entry.next ? [entry.next] : []);
  add("CRON", times.length ? `${cron.length} scheduled · next in ${duration(Math.min(...times) - now)}` : `${cron.length} scheduled`,
    cron.map((entry) => R(P(`github ${entry.workflow}   ${entry.cron} UTC`),
      P(entry.next ? `   in ${duration(entry.next - now)}` : ""),
      P(entry.last ? `   ${entry.conclusion === "success" ? "✓" : "✗"} ${duration(now - entry.last)} ago` : "",
        entry.conclusion && entry.conclusion !== "success" ? "red" : "gray"))), 30);
  if (data.activity?.times.length) {
    const hours = Array.from({ length: 24 }, () => 0);
    const start = now - 86_400_000;
    for (const at of data.activity.times) if (at >= start) hours[Math.min(23, Math.floor((at - start) / 3_600_000))]++;
    const peak = Math.max(...hours);
    const graph = hours.map((amount) => amount ? "▁▂▃▄▅▆▇█"[Math.ceil(8 * amount / peak) - 1] : " ").join("");
    add("ACTIVITY", `${data.activity.kind} in 24 h`,
      [R(P(graph, "magenta"), P(`   ${data.activity.times.length} ${data.activity.kind} · peak ${peak}/h`))], 20);
  }
  add("OPEN PRS", `${pulls?.length ?? 0} open`, (pulls ?? []).map((pr) => R(...prParts(pr), P(`   ${pr.title}`))), 40);
  return sectionList;
}

function header(section: Section, width: number): Row {
  const left = `─ ${section.title} ─`;
  const right = section.note ? ` ${section.note}` : "";
  const space = Math.max(0, width - Bun.stringWidth(left + right));
  return R(P(left, "heading"), P("─".repeat(space), "gray"), P(right, "gray"));
}

export function formatView(data: ViewData, options: {
  width: number; height?: number; color?: boolean; once?: boolean; selection?: Selection; footer?: string;
}): string[] {
  const { width, height, color = false, once = false, selection = {} } = options;
  const inner = Math.max(0, width - 4);
  const rendered = sections(data, selection).map((section) => ({ ...section, hidden: 0 }));
  const title = `┌─ Fleet · ${safeText(data.repo)} `;
  const footer = R(P(options.footer ?? "Tab questions · 1–4 answer · t type · ↑↓ agents · Enter attach · q quit", "gray"));
  const top = R(P(title, "gray"), P("─".repeat(Math.max(0, width - Bun.stringWidth(title) - 1)) + "┐", "gray"));
  const bottom = R(P(`└${"─".repeat(Math.max(0, width - 2))}┘`, "gray"));
  let summary = metrics(data);
  const reserved = () => (once ? 2 : 3) + Number(Boolean(summary));
  const count = () => reserved() + rendered.reduce((sum, section) =>
    sum + section.rows.length + 1 + Number(section.hidden > 0), 0);

  if (!once && height !== undefined) {
    while (count() > height) {
      const shrink = rendered.filter((section) => section.rows.filter((row) => !row.pinned).length >= 2)
        .sort((a, b) => b.rows.length - a.rows.length || a.priority - b.priority)[0];
      if (shrink) {
        const index = shrink.rows.findLastIndex((row) => !row.pinned);
        shrink.rows.splice(index, 1);
        shrink.hidden++;
        continue;
      }
      const drop = rendered.filter((section) => !section.rows.some((row) => row.pinned))
        .sort((a, b) => a.priority - b.priority)[0];
      if (drop) { rendered.splice(rendered.indexOf(drop), 1); continue; }
      if (summary) { summary = undefined; continue; }
      break;
    }
  }

  const body: Row[] = summary ? [summary] : [];
  for (const section of rendered) {
    body.push(header(section, inner), ...section.rows);
    if (section.hidden) body.push(R(P(`  +${section.hidden} more`, "gray")));
  }
  if (!once && height !== undefined && body.length + 3 > height) {
    const pinned = body.filter((row) => row.pinned);
    if (pinned.length && height < pinned.length + 3) {
      return [...pinned, footer].slice(0, height).map((row) => fitted(row.parts, width, color));
    }
  }
  if (!once) {
    while (height !== undefined && body.length + 3 < height) body.push(R());
    body.push(footer);
  }
  if (once) {
    return [`Fleet · ${safeText(data.repo)}`, ...body.map((row) => row.parts.map((part) => safeText(part.text) +
      (/ $/.test(part.text) ? " " : "")).join("").trimEnd())];
  }
  return [fitted(top.parts, width, color),
    ...body.map((row) => width < 4 ? fitted(row.parts, width, color) : `│ ${fitted(row.parts, inner, color)} │`),
    fitted(bottom.parts, width, color)];
}
