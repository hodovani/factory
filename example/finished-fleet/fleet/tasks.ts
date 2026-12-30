// Reads the task lines of a tasks.md file:
// - [ ] T002 [P] Show the agents (after T001)
// - [ ] T003 Send mails (held: the user decides)
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Task } from './types.ts';

export function parseTasks(text: string): Task[] {
  const tasks: Task[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^- \[([ xX])\] (T\d{3,})\s+(\[P\]\s+)?(.+?)(?:\s+\(after ([^)]+)\))?(?:\s+\(held: ([^)]+)\))?\s*$/);
    if (!match) continue;
    tasks.push({
      id: match[2],
      title: match[4],
      done: match[1] !== ' ',
      parallel: Boolean(match[3]),
      held: match[6] ?? null,
      after: match[5] ? match[5].split(/[,\s]+/).filter(Boolean) : [],
    });
  }
  const ids = tasks.map((task) => task.id);
  const twice = ids.find((id, index) => ids.indexOf(id) !== index);
  if (twice) throw new Error(`${twice} is in the file two times. Give each task its own ID.`);
  tasks.forEach((task, index) => {
    const wrong = task.after.find((id) => !ids.slice(0, index).includes(id));
    if (wrong) throw new Error(`${task.id} waits for ${wrong}, but no task above it is ${wrong}.`);
  });
  return tasks;
}

/** All tasks of all specs in a checkout, each with the folder of its spec. */
export function readTasks(checkout: string): Task[] {
  const root = join(checkout, 'specs');
  if (!existsSync(root)) return [];
  return readdirSync(root).sort().flatMap((folder) => {
    const file = join(root, folder, 'tasks.md');
    return existsSync(file) ? parseTasks(readFileSync(file, 'utf8')).map((task) => ({ ...task, spec: folder, file })) : [];
  });
}

/** The specs, with the title from the first heading of spec.md. */
export function readSpecs(checkout: string) {
  const root = join(checkout, 'specs');
  if (!existsSync(root)) return [];
  return readdirSync(root).sort().filter((name) => existsSync(join(root, name, 'spec.md')))
    .map((name) => ({ name, title: readFileSync(join(root, name, 'spec.md'), 'utf8').match(/^# (.+)$/m)?.[1].trim() ?? '' }));
}
