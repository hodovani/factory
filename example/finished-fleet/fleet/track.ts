// Makes one GitHub issue per task and one tracking issue. Skips the issues that exist.
import { basename } from 'node:path';
import { run } from './git.ts';
import type { Task } from './types.ts';

export function track({ checkout, spec, tasks, create, say = console.log }: {
  checkout: string; spec: string; tasks: Task[]; create?: boolean; say?: (text: string) => void;
}) {
  const trackingTitle = `Spec ${basename(spec)}`;
  if (!create) {
    say(`Plan: "${trackingTitle}" with ${tasks.length} issues`);
    for (const task of tasks) say(`  ${task.id} ${task.title}${task.after.length ? `  (waits for ${task.after.join(', ')})` : ''}`);
    return say('\nNothing was created. Add --create to make the issues.');
  }
  const gh = (...args) => run('gh', args, checkout);
  const list = (label) => JSON.parse(gh('issue', 'list', '--label', label, '--state', 'all', '--limit', '1000', '--json', 'number,title'));
  gh('label', 'create', 'fleet', '--color', '27C8E8', '--description', 'A task for the fleet', '--force');
  gh('label', 'create', 'fleet-tracking', '--color', '72E35A', '--description', 'Tracks one spec', '--force');
  const existing = list('fleet');
  const numbers = {};
  for (const task of tasks) {
    const title = `${task.id} ${task.title}`;
    const found = existing.find((issue) => issue.title.startsWith(`${task.id} `));
    if (found && found.title !== title) throw new Error(`#${found.number} "${found.title}" already uses ${task.id}. Task IDs must be unique in the repo.`);
    if (found) { numbers[task.id] = found.number; say(`exists   #${found.number} ${title}`); continue; }
    const waits = task.after.map((id) => `#${numbers[id]}`).join(', ');
    const url = gh('issue', 'create', '--title', title, '--label', 'fleet', '--body', [`Spec: \`specs/${spec}/spec.md\``, waits && `Waits for: ${waits}`].filter(Boolean).join('\n\n'));
    numbers[task.id] = Number(url.split('/').pop());
    say(`created  ${url}`);
  }
  const tracking = list('fleet-tracking').find((issue) => issue.title === trackingTitle);
  if (tracking) return say(`exists   #${tracking.number} ${trackingTitle}`);
  const checklist = tasks.map((task) => `- [${task.done ? 'x' : ' '}] #${numbers[task.id]}`).join('\n');
  say(`created  ${gh('issue', 'create', '--title', trackingTitle, '--label', 'fleet-tracking', '--body', `Spec: \`specs/${spec}/spec.md\`\n\n${checklist}`)}`);
}
