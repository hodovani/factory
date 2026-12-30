// How much of your plan is used. Codex writes it to its session files. Claude Code gives it to a status line command.
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const TAIL = 256 * 1024;

function tail(file: string) {
  const size = statSync(file).size;
  const buffer = Buffer.alloc(Math.min(size, TAIL));
  const handle = openSync(file, 'r');
  try { readSync(handle, buffer, 0, buffer.length, size - buffer.length); } finally { closeSync(handle); }
  return buffer.toString('utf8');
}

const window = (name: string, used: number, resetsAt: number) => (Number.isFinite(used) ? [{ name, used, resetsAt: Number.isFinite(resetsAt) ? resetsAt * 1000 : null }] : []);
const label = (minutes: number) => (minutes >= 1440 ? (minutes === 10_080 ? 'week' : `${Math.round(minutes / 1440)}d`) : `${Math.round(minutes / 60)}h`);

export function parseCodex(text: string) {
  for (const line of text.split('\n').reverse()) {
    if (!line.includes('"rate_limits"')) continue;
    try {
      const limits = JSON.parse(line).payload?.rate_limits;
      const found = [limits?.primary, limits?.secondary].flatMap((item) => (item ? window(label(item.window_minutes), item.used_percent, item.resets_at) : []));
      if (found.length) return found;
    } catch { /* A cut or unknown line */ }
  }
  return null;
}

/** The newest numbers under ~/.codex/sessions/YYYY/MM/DD. */
export function readCodex(home = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  let folder = join(home, 'sessions');
  if (!existsSync(folder)) return null;
  try {
    for (let depth = 0; depth < 3; depth += 1) folder = join(folder, readdirSync(folder).filter((name) => /^\d+$/.test(name)).sort().at(-1));
    const files = readdirSync(folder).filter((name) => name.endsWith('.jsonl')).map((name) => join(folder, name));
    for (const file of files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs).slice(0, 5)) {
      const found = parseCodex(tail(file));
      if (found) return found;
    }
  } catch { /* No sessions yet */ }
  return null;
}

/** The input that Claude Code gives to a status line command. */
export function parseClaude(input: any) {
  const limits = input?.rate_limits ?? {};
  const found = [...window('5h', limits.five_hour?.used_percentage, limits.five_hour?.resets_at), ...window('week', limits.seven_day?.used_percentage, limits.seven_day?.resets_at)];
  return found.length ? found : null;
}
