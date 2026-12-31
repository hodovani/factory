import { emitKeypressEvents } from "node:readline";
import { connect } from "./hc.ts";
import { answer } from "./messages.ts";
import { State, terminals, type Identity, type Terminal } from "./state.ts";
import { ViewSource } from "./view-data.ts";
import { demoData } from "./view-demo.ts";
import { attachable, formatView, openQuestions, type Selection } from "./view-format.ts";
import { flushDeliveries } from "./watchdog.ts";

export type Key = { name?: string; ctrl?: boolean; shift?: boolean; meta?: boolean };
type Action = "quit" | "question" | "previous-question" | "up" | "down" | "enter" | "type" | "cancel" | number;

export function keyAction(key: Key): Action | undefined {
  if (key.ctrl) return key.name === "c" ? "quit" : undefined;
  if (key.meta) return;
  switch (key.name) {
    case "q": return "quit";
    case "tab": return key.shift ? "previous-question" : "question";
    case "up": return "up";
    case "down": return "down";
    case "return":
    case "enter": return "enter";
    case "t": return "type";
    case "escape": return "cancel";
    case "1":
    case "2":
    case "3":
    case "4": return Number(key.name);
  }
}

export function changes(previous: string[], next: string[]): string {
  let output = "";
  const count = Math.max(previous.length, next.length);
  for (let i = 0; i < count; i++) {
    if (previous[i] !== next[i]) output += `\x1b[${i + 1};1H\x1b[2K${next[i] ?? ""}`;
  }
  return output;
}

function cycle<T extends { id?: string; address?: string }>(entries: T[], id: string | undefined, delta: number) {
  const match = entries.findIndex((entry) => (entry.id ?? entry.address) === id);
  const next = match < 0 ? delta < 0 ? entries.length - 1 : 0 : (match + delta + entries.length) % entries.length;
  return entries[next];
}

async function submit(repo: Identity, id: string, input: string) {
  const client = connect(true, undefined, 5000);
  try {
    const state = new State(client.call, repo.name);
    const caller = process.env.HC_TERMINAL_ID;
    const actor = caller ? await client.call<Terminal>("terminal.get", { terminal: caller }) : undefined;
    await state.change((doc) => answer(doc, id, input, actor, repo.name));
    const live = await terminals(client.call, repo.name);
    if (!live.some((agent) => agent.labels?.role === "watchdog")) await flushDeliveries(state, repo, live);
  } finally { client.close(); }
}

export async function fleetView(repo: Identity, args: string[], stalledMinutes: number) {
  if (args.some((arg) => !["--once", "--demo"].includes(arg))) {
    throw new Error("Use view with optional --once and --demo.");
  }
  const demo = args.includes("--demo");
  if (args.includes("--once") || !process.stdout.isTTY || !process.stdin.isTTY) {
    const source = demo ? undefined : new ViewSource(repo, stalledMinutes);
    try {
      const data = source ? await source.once() : demoData();
      console.log(formatView(data, { width: 106, once: true }).join("\n"));
    } finally { source?.close(); }
    return;
  }

  const input = process.stdin;
  const stdout = process.stdout;
  const raw = input.isRaw;
  let previous: string[] = [];
  let active = false;
  let queue = Promise.resolve();
  let finished = false;
  let message = "";
  let editing: { id: string; text: string } | undefined;
  const selection: Selection = {};
  const source = demo ? undefined : new ViewSource(repo, stalledMinutes, paint);
  const data = source?.data ?? demoData();
  const { promise: done, resolve: finish } = Promise.withResolvers<void>();

  function paint() {
    if (!active || finished) return;
    if (!editing && selection.question && !openQuestions(data).some((q) => q.id === selection.question)) {
      selection.question = undefined;
    }
    const next = formatView(data, { width: stdout.columns || 80, height: stdout.rows || 24,
      color: !process.env.NO_COLOR, selection,
      footer: editing ? `Answer ${editing.id} · ${editing.text}   Enter send · Esc cancel` : message || undefined });
    const output = changes(previous, next);
    if (output) stdout.write(output);
    previous = next;
  }

  function activate() {
    if (active) return;
    active = true;
    previous = [];
    stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[2J\x1b[H");
    input.setRawMode(true);
    input.on("keypress", handle);
    input.resume();
    paint();
  }

  function restore() {
    if (!active) return;
    active = false;
    input.off("keypress", handle);
    input.pause();
    input.setRawMode(raw);
    stdout.write("\x1b[0m\x1b[?7h\x1b[?25h\x1b[?1049l");
  }

  function quit() {
    finished = true;
    finish();
  }

  async function attach(address: string) {
    if (demo) { message = "Demo terminal selected. Enter attaches in a live fleet."; return; }
    if (!attachable(data).some((agent) => agent.address === address)) return;
    restore();
    try {
      const child = Bun.spawn(["hc", "attach", address], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
      if (await child.exited !== 0) message = "Herdr Core could not attach to that agent.";
    } finally {
      if (!finished) activate();
    }
  }

  async function send(id: string, value: string) {
    const question = openQuestions(data).find((q) => q.id === id);
    if (!question || data.warnings.hc) { message = "The question is unavailable. Select it again after reconnecting."; return; }
    if (demo) {
      const text = /^\d+$/.test(value) ? question.options[Number(value) - 1] : value.trim();
      if (!text) throw new Error("Select an option number or enter an answer.");
      question.answer = { text, at: Date.now(), source: "user" };
    } else await submit(repo, id, value);
    selection.question = undefined;
    message = `Saved the answer to ${id}.`;
  }

  async function act(text: string | undefined, key: Key) {
    const action = keyAction(key);
    if (key.ctrl && action === "quit") return quit();
    if (editing) {
      if (action === "cancel") editing = undefined;
      else if (action === "enter" && editing.text.trim()) {
        const { id, text } = editing;
        editing = undefined;
        await send(id, text);
      } else if (key.name === "backspace") editing.text = Array.from(editing.text).slice(0, -1).join("");
      else if (!key.ctrl && !key.meta && text && !/[\x00-\x1f\x7f-\x9f]/.test(text)) {
        editing.text = (editing.text + text).slice(0, 4000);
      }
      return;
    }
    if (action === "quit") return quit();
    if (action === "question" || action === "previous-question") {
      selection.question = cycle(openQuestions(data), selection.question, action === "question" ? 1 : -1)?.id;
      selection.agent = undefined;
    } else if (action === "up" || action === "down") {
      selection.agent = cycle(attachable(data), selection.agent, action === "down" ? 1 : -1)?.address;
      selection.question = undefined;
    } else if (action === "enter" && selection.agent) {
      await attach(selection.agent);
    } else if (action === "type" && selection.question) {
      editing = { id: selection.question, text: "" };
    } else if (typeof action === "number" && selection.question) {
      await send(selection.question, String(action));
    } else if (action === "cancel") {
      delete selection.question;
      delete selection.agent;
    }
  }

  function handle(text: string | undefined, key: Key) {
    if (key.ctrl && key.name === "c") return quit();
    queue = queue.then(async () => {
      if (finished || !active) return;
      message = "";
      await act(text, key);
    }).catch((error) => { message = error instanceof Error ? error.message : String(error); }).finally(paint);
  }

  emitKeypressEvents(input);
  stdout.on("resize", paint);
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
  try {
    activate();
    source?.start();
    await done;
  } finally {
    restore();
    source?.close();
    stdout.off("resize", paint);
    process.off("SIGINT", quit);
    process.off("SIGTERM", quit);
  }
}
