import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { HcError, type Rpc } from "./hc.ts";
import { isBlocked, type Delivery, type FleetState, type Paste, type Pulse, type State, type Terminal } from "./state.ts";

export function clean(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")
    .slice(0, 4000).trim();
}

type Message =
  | { kind: "pulse"; step: string; text: string; progress?: number }
  | { kind: "ask"; text: string; why: string; options: string[]; onlyUser: boolean }
  | { kind: "report"; text: string };

export function parseMessage(kind: string, args: string[]): Message {
  const [first, ...rest] = args;
  const firstText = clean(first ?? "");
  if (!firstText) throw new Error(`Add text to the ${kind} command.`);
  if (kind === "report" && rest.length === 0) return { kind, text: firstText };
  if (kind === "pulse") {
    const [body, flag, value] = rest;
    const progress = Number(value);
    if (clean(body ?? "") && (rest.length === 1 ||
        (rest.length === 3 && flag === "--progress" && /^\d+$/.test(value) && progress <= 100))) {
      return { kind, step: firstText, text: clean(body), progress: flag ? progress : undefined };
    }
    throw new Error('Use pulse <step> "text" with optional --progress from 0 to 100.');
  }
  if (kind === "ask") {
    let why = "";
    let onlyUser = false;
    const options: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i];
      if (flag === "--only-user") { onlyUser = true; continue; }
      const value = clean(rest[++i] ?? "");
      if (flag === "--why" && value) why = value;
      else if (flag === "--option" && value) options.push(value);
      else throw new Error("Use --why, --option, or --only-user with ask.");
    }
    if (why && options.length >= 2 && options.length <= 4) {
      return { kind, text: firstText, why, options, onlyUser };
    }
    throw new Error("Add a reason and two to four options. Put the recommended option first.");
  }
  throw new Error('Use report "text".');
}

type Envelope = { id: string; from: string; at: number; message: Message };
const outbox = (cwd: string) => join(cwd, ".fleet", "outbox");

export function envelope(from: string, message: Message): Envelope {
  return { id: randomUUID(), from, at: Date.now(), message };
}

export async function writeOutbox(cwd: string, item: Envelope) {
  const folder = outbox(cwd);
  await mkdir(folder, { recursive: true });
  try {
    await writeFile(join(folder, ".gitignore"), "*\n", { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const name = `${item.at}-${item.id}`;
  const temp = join(folder, `${name}.tmp`);
  await writeFile(temp, JSON.stringify(item), { flag: "wx" });
  await rename(temp, join(folder, `${name}.json`));
}

function decode(raw: string): Envelope {
  const item = JSON.parse(raw);
  if (!item || typeof item.id !== "string" || !/^[a-f0-9-]{36}$/.test(item.id) ||
      typeof item.from !== "string" || !Number.isSafeInteger(item.at)) throw new Error("Invalid outbox message.");
  const message = item.message;
  if (!message || typeof message.text !== "string") throw new Error("Invalid outbox text.");
  let args = [message.text];
  if (message.kind === "pulse" && typeof message.step === "string") {
    args = [message.step, message.text];
    if (message.progress !== undefined) args.push("--progress", String(message.progress));
  } else if (message.kind === "ask" && typeof message.why === "string" &&
      Array.isArray(message.options) && message.options.every((option: unknown) => typeof option === "string")) {
    args.push("--why", message.why, ...message.options.flatMap((option: string) => ["--option", option]));
    if (message.onlyUser === true) args.push("--only-user");
  } else if (message.kind !== "report") {
    throw new Error("Invalid outbox command.");
  }
  return { id: item.id, from: item.from, at: item.at, message: parseMessage(message.kind, args) };
}

export async function acceptMessage(state: State, item: Envelope, sender: Terminal) {
  if (sender.address !== item.from || sender.labels?.fleet !== state.name ||
      !["lead", "builder", "reviewer", "critic"].includes(sender.labels?.role ?? "")) {
    throw new Error("Only agents in this fleet can send that message.");
  }
  return state.change((doc) => {
    if (Object.hasOwn(doc.seen, item.id)) return;
    doc.seen[item.id] = true;
    const { message, from, at } = item;
    if (message.kind === "pulse") {
      const pulse: Pulse = { step: message.step, text: message.text, progress: message.progress, at, publishedAt: Date.now() };
      if ((doc.pulses[from]?.at ?? 0) <= at) doc.pulses[from] = pulse;
      return;
    }
    if (message.kind === "ask") {
      const id = `Q${doc.nextQuestion++}`;
      doc.questions[id] = { id, from, name: sender.name ?? from, at,
        text: message.text, why: message.why, options: message.options,
        onlyUser: message.onlyUser || sender.labels?.role === "lead" };
      if (!doc.questions[id].onlyUser) doc.pending[item.id] = {
        to: "@lead", caller: from,
        text: `${id} from ${sender.name ?? from}: ${message.text}\n${message.why}\n${message.options.map((option, i) => `${i + 1}. ${option}`).join("\n")}`,
      };
      return id;
    }
    doc.reports[from] = at;
    const task = sender.labels?.task;
    if (task && sender.labels?.role === "reviewer" && doc.tasks[task]) {
      doc.tasks[task].review = message.text;
    }
    if (sender.labels?.role !== "lead") {
      doc.pending[item.id] = { to: "@lead", caller: from, text: message.text };
    }
  });
}

export async function drainOutboxes(state: State, agents: Terminal[]) {
  const files: { path: string; cwd: string; name: string }[] = [];
  for (const cwd of new Set(agents.map((agent) => agent.cwd))) {
    try {
      if (await realpath(outbox(cwd)) !== join(await realpath(cwd), ".fleet", "outbox")) continue;
      for (const entry of await readdir(outbox(cwd), { withFileTypes: true })) {
        if (entry.isFile() && /^\d{13}-[a-f0-9-]{36}\.json$/.test(entry.name)) {
          files.push({ path: join(outbox(cwd), entry.name), cwd, name: entry.name });
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  for (const { path, cwd } of files) {
    let item: Envelope;
    try {
      if ((await stat(path)).size > 40_000) continue;
      item = decode(await readFile(path, "utf8"));
      const sender = agents.find((agent) => agent.address === item.from);
      if (!sender || await realpath(sender.cwd) !== await realpath(cwd)) continue;
      await acceptMessage(state, item, sender);
    } catch {
      continue;
    }
    await unlink(path);
  }
}

export function answer(doc: FleetState, id: string, input: string, actor?: Terminal, fleet?: string) {
  const question = doc.questions[id];
  if (!/^Q\d+$/.test(id) || !question) throw new Error(`Question ${id} does not exist.`);
  const role = actor?.labels?.role;
  if (role && (role !== "lead" || actor?.labels?.fleet !== fleet || question.onlyUser)) {
    throw new Error("Only the maintainer can answer this question.");
  }
  if (question.answer && (role || question.answer.source === "user")) {
    throw new Error(`Question ${id} already has an answer.`);
  }
  const value = clean(input);
  const text = /^\d+$/.test(value) ? question.options[Number(value) - 1] : value;
  if (!text) throw new Error("Select an option number or enter an answer.");
  question.answer = { text, source: role ? "rule" : "user", at: Date.now() };
  doc.pending[`answer-${id}`] = { to: question.from, caller: actor?.address, text: `Answer to ${id}: ${text}` };
  return question.answer;
}

export function retryable(error: unknown): boolean {
  return error instanceof HcError && (error.kind === "blocked" ||
    error.kind === "status_mismatch" || error.message.includes("its output has not settled"));
}

export async function deliver(rpc: Rpc, item: Delivery, terminal: string, options: {
  checkpoint?: (paste: Paste | undefined) => Promise<void>;
  pause?: (ms: number) => Promise<void>;
} = {}): Promise<boolean> {
  const target = { terminal, caller: item.caller };
  const before = await rpc<Terminal>("terminal.get", target);
  if (before.state !== "live" || isBlocked(before)) return false;
  const resuming = item.pasted?.terminal === terminal;
  let paste = resuming ? item.pasted : undefined;
  if (!paste) {
    if (item.first && (before.status
      ? !["idle", "done"].includes(before.status.state)
      : Object.keys(before.records ?? {}).length > 0 || Date.now() - before.created_ms < 5000)) return false;
    paste = { terminal, turn: before.turn ?? 0, at: Date.now(), sending: true };
    await options.checkpoint?.(paste);
    try {
      const sent = await rpc<{ started?: boolean | null }>("terminal.send", { ...target, text: item.text });
      if (sent?.started === true || (!before.status && sent?.started == null)) return true;
    } catch (error) {
      if (retryable(error)) { await options.checkpoint?.(undefined); return false; }
      throw error;
    }
    paste = { ...paste, sending: false };
    await options.checkpoint?.(paste);
    await (options.pause ?? Bun.sleep)(3000);
  }
  const after = resuming ? before : await rpc<Terminal>("terminal.get", target);
  if ((after.turn ?? 0) > paste.turn) return true;
  if (after.state !== "live" || isBlocked(after) || after.status?.state !== "idle" || paste.sending || paste.nudged) return false;
  await options.checkpoint?.({ ...paste, nudged: true });
  try {
    await rpc("terminal.keys", { ...target, keys: ["enter"] });
  } catch (error) {
    if (retryable(error)) { await options.checkpoint?.(paste); return false; }
    throw error;
  }
  const submitted = await rpc<Terminal>("terminal.get", target);
  return (submitted.turn ?? 0) > paste.turn;
}

export function uncertainDelivery(item: Delivery, now = Date.now()) {
  return Boolean(item.pasted && (item.pasted.sending || item.pasted.nudged) && now - item.pasted.at >= 15_000);
}
