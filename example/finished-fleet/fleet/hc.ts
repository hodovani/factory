// A small client for hc: JSON-RPC over `hc connect`, one message per line.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Hc, Status, Terminal } from './types.ts';

const startHc = () => spawn('hc', ['connect'], { windowsHide: true });

export class HcError extends Error {
  kind?: string;

  constructor({ message, data }: { message: string; data?: { hint?: string; kind?: string } }) {
    super(data?.hint ? `${message} (${data.hint})` : message);
    this.kind = data?.kind;
  }
}

/** One connection for calls: `await hc.call('terminal.list')`. */
export function openHc(start = startHc): Hc {
  const child = start();
  const waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  let nextId = 1;
  let problem: Error | null = null;
  const fail = (message: string) => {
    problem ??= new Error(message);
    for (const { reject } of waiting.values()) reject(problem);
    waiting.clear();
  };
  child.on('error', (error: NodeJS.ErrnoException) => fail(error.code === 'ENOENT' ? 'hc is not installed' : error.message));
  child.on('close', () => fail('The connection to hc is lost'));
  child.stdin.on('error', () => {});
  child.stderr.resume();
  createInterface({ input: child.stdout }).on('line', (line) => {
    let message: any;
    try { message = JSON.parse(line); } catch { return; }
    const call = waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    if (message.error) call.reject(new HcError(message.error));
    else call.resolve(message.result);
  });
  return {
    get lost() { return problem !== null; },
    call(method, params = {}) {
      if (problem) return Promise.reject(problem);
      return new Promise((resolve, reject) => {
        const id = nextId++;
        waiting.set(id, { resolve, reject });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    close() { child.kill(); },
  };
}

/** The status of an agent. Some agents report an open question only as a record, for example "trust this folder?". */
export function stateOf(terminal: Terminal): Status | null {
  if (Object.values(terminal.records ?? {}).some((record) => record.state === 'blocked')) return 'blocked';
  return terminal.status?.state ?? null;
}

/** Ready for its first message. An agent that reports nothing (`quiet`) gets five seconds to start. */
export function isReady(terminal: Terminal, quiet: boolean, now = Date.now()) {
  if (terminal.state !== 'live' || stateOf(terminal) === 'blocked') return false;
  return quiet ? now - terminal.created_ms > 5000 : ['idle', 'done'].includes(stateOf(terminal));
}

/** Types a message, but never into an open question: the text could answer it. */
export async function sendText(hc: Hc, address: string, text: string) {
  const terminal = await hc.call('terminal.get', { terminal: address });
  if (terminal.state !== 'live') throw new Error(`${terminal.name ?? address} does not run any more`);
  if (stateOf(terminal) === 'blocked') throw new Error(`${terminal.name ?? address} waits for your answer in its terminal`);
  await hc.call('terminal.send', { terminal: address, text });
  if (['idle', 'done'].includes(stateOf(terminal) ?? '')) await makeSureItStarted(hc, address, terminal.turn ?? 0);
}

/** Codex can take the Enter as a part of the pasted text. Then the message waits in its input line and nobody notices. */
async function makeSureItStarted(hc: Hc, address: string, turn: number) {
  for (let look = 1; look <= 16; look += 1) {
    await new Promise((done) => setTimeout(done, 500));
    const terminal: Terminal = await hc.call('terminal.get', { terminal: address });
    if (terminal.state !== 'live' || !['idle', 'done'].includes(stateOf(terminal) ?? '') || (terminal.turn ?? 0) > turn) return;
    if (look % 6 === 0) await hc.call('terminal.keys', { terminal: address, keys: ['enter'] });
  }
}

/** Applies one message to the map of terminals. Returns 'terminals', the name of a changed document, or null. */
export function applyMessage(terminals: Map<string, Terminal>, message: any): string | null {
  const snapshot = message.id === 1 ? message.result?.terminals
    : message.method === 'missed' ? message.params.terminals : null;
  if (snapshot) {
    terminals.clear();
    for (const terminal of snapshot) terminals.set(terminal.address, terminal);
    return 'all';
  }
  if (message.method !== 'event') return null;
  const { type, terminal: address, data } = message.params;
  if (type === 'doc') return `doc:${data.name}`;
  if (type === 'created' || type === 'restarted') {
    terminals.set(address, data);
    return 'terminals';
  }
  if (type === 'removed') return terminals.delete(address) ? 'terminals' : null;
  const terminal = terminals.get(address);
  if (!terminal) return null;
  if (type === 'finished') Object.assign(terminal, data, { state: 'finished' });
  else if (type === 'status' || type === 'labels' || type === 'lost') {
    const { record, ...fields } = data;
    Object.assign(terminal, fields);
  } else return null;
  return 'terminals';
}

export interface HcUpdate { terminals: Terminal[]; problem: string | null; changed: string | null }

/** Follows all terminals and documents. Connects again after a loss and keeps the last data meanwhile. */
export function followHc({ onChange, start = startHc, retryMs = 2000 }: {
  onChange: (update: HcUpdate) => void; start?: typeof startHc; retryMs?: number;
}) {
  const terminals = new Map<string, Terminal>();
  let child: ReturnType<typeof startHc>;
  let timer: Timer;
  let stopped = false;
  const connect = () => {
    let over = false;
    const lost = (problem: string) => {
      if (over || stopped) return;
      over = true;
      child.kill();
      onChange({ terminals: [...terminals.values()], problem, changed: null });
      timer = setTimeout(connect, retryMs);
    };
    child = start();
    child.on('error', (error: NodeJS.ErrnoException) => lost(error.code === 'ENOENT' ? 'hc is not installed' : error.message));
    child.on('close', () => lost('The connection to hc is lost'));
    child.stdin.on('error', () => {});
    child.stderr.resume();
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (over) return;
      let message: any;
      try { message = JSON.parse(line); } catch { return; }
      if (message.error) return lost(message.error.message);
      const changed = applyMessage(terminals, message);
      if (changed) onChange({ terminals: [...terminals.values()], problem: null, changed });
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'events.subscribe', params: {} })}\n`);
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    child.kill();
  };
}
