// Messages from an agent: pulse, question and report. They go to hc.
// The sandbox of an agent can block hc. Then they wait as files in its worktree, and the watchdog delivers them.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sendText } from './hc.ts';
import { addQuestion, setPulse, updateStore } from './store.ts';
import type { Hc, Store, Terminal } from './types.ts';

export type AgentMessage =
  | { kind: 'pulse'; step: string; text: string; progress?: number }
  | { kind: 'ask'; question: string; why?: string; options: string[]; onlyUser?: boolean }
  | { kind: 'report'; text: string };

const MAX_BYTES = 50_000;
const outbox = (folder: string) => join(folder, '.fleet', 'outbox');
const sameFolder = (a: string, b: string) => { try { return realpathSync.native(a) === realpathSync.native(b); } catch { return false; } };
const nameOf = (terminal: Terminal) => terminal.name ?? terminal.address;

/** Finds mistakes while the agent can still correct them. */
export function checkMessage(message: AgentMessage) {
  const store: Store = { pulses: {}, questions: [], nextQuestion: 1, firstMessages: {}, usage: {} };
  if (message.kind === 'pulse') setPulse(store, 'x', message);
  else if (message.kind === 'ask') addQuestion(store, { ...message, from: 'x', terminal: 'x' });
  else if (message.kind !== 'report') throw new Error('Unknown message');
  else if (!message.text) throw new Error('Write the report: report "text"');
}

export async function deliverMessage(hc: Hc, fleet: string, from: Terminal, message: AgentMessage): Promise<string> {
  checkMessage(message);
  if (message.kind === 'pulse') {
    await updateStore(hc, fleet, (store) => setPulse(store, nameOf(from), message));
    return '';
  }
  if (message.kind === 'ask') {
    const id = await updateStore(hc, fleet, (store) => addQuestion(store, { ...message, from: nameOf(from), terminal: from.address }));
    return `${id} is asked. End your turn now. The answer comes as a message.`;
  }
  const { terminals }: { terminals: Terminal[] } = await hc.call('terminal.list');
  const lead = terminals.find((item) => item.state === 'live' && item.labels?.fleet === fleet && item.labels.role === 'lead');
  if (!lead) throw new Error('No lead is running. Write your report as your last message');
  await sendText(hc, lead.address, `Report from ${nameOf(from)}: ${message.text}`);
  return 'sent';
}

/** Keeps a message in the worktree. The folder ignores itself, so Git does not see it. */
export function writeOutbox(folder: string, terminal: string, message: AgentMessage, now = Date.now()) {
  checkMessage(message);
  mkdirSync(outbox(folder), { recursive: true });
  writeFileSync(join(folder, '.fleet', '.gitignore'), '*\n');
  const file = join(outbox(folder), `${now}-${process.pid}`);
  writeFileSync(`${file}.tmp`, JSON.stringify({ terminal, message }));
  renameSync(`${file}.tmp`, `${file}.json`);
}

/** Delivers the waiting messages, oldest first. A message that cannot go out now stays for the next try. */
export async function deliverOutboxes(hc: Hc, fleet: string, say: (text: string) => void) {
  const { terminals }: { terminals: Terminal[] } = await hc.call('terminal.list');
  const agents = terminals.filter((item) => item.labels?.fleet === fleet && item.labels.role && item.cwd);
  for (const folder of new Set(agents.map((agent) => agent.cwd))) {
    if (!existsSync(outbox(folder))) continue;
    for (const name of readdirSync(outbox(folder)).filter((item) => item.endsWith('.json')).sort()) {
      const file = join(outbox(folder), name);
      let from: Terminal | undefined;
      let message: AgentMessage;
      try {
        const info = lstatSync(file);
        if (!info.isFile() || info.size > MAX_BYTES) throw new Error('not a message');
        const content = JSON.parse(readFileSync(file, 'utf8'));
        message = content.message;
        // The file says who wrote it. Believe it only for an agent that works in this folder.
        from = agents.find((agent) => agent.address === content.terminal && sameFolder(agent.cwd, folder));
        if (!from) throw new Error('no agent of this folder wrote it');
        checkMessage(message);
      } catch (error: any) {
        say(`removed a message in ${folder}: ${error.message}`);
        rmSync(file, { force: true });
        continue;
      }
      try {
        await deliverMessage(hc, fleet, from, message);
        rmSync(file, { force: true });
        say(`${nameOf(from)}: delivered its ${message.kind}`);
      } catch (error: any) {
        say(`${nameOf(from)}: ${error.message}`);
        break;
      }
    }
  }
}
