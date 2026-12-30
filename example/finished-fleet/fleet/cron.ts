// The schedules of the GitHub Actions workflows. GitHub reads cron times in UTC.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { clean } from './store.ts';

const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
const NAMES = [null, null, null, 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' '), 'sun mon tue wed thu fri sat'.split(' ')];

function field(text: string, index: number): Set<number> | null {
  const [min, max] = RANGES[index];
  const number = (part) => {
    const name = NAMES[index]?.indexOf(part.toLowerCase()) ?? -1;
    return name >= 0 ? name + min : Number(part);
  };
  const values = new Set<number>();
  for (const item of text.split(',')) {
    const [range, step = '1'] = item.split('/');
    const [from, to] = range === '*' ? [min, max] : range.includes('-') ? range.split('-').map(number) : [number(range), item.includes('/') ? max : number(range)];
    if (![from, to, Number(step)].every(Number.isInteger) || from < min || to > max || Number(step) < 1) return null;
    for (let value = from; value <= to; value += Number(step)) values.add(index === 4 ? value % 7 : value);
  }
  return values;
}

export function nextRun(expression: string, now: number) {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minutes, hours, days, months, weekdays] = parts.map(field);
  if (![minutes, hours, days, months, weekdays].every(Boolean)) return null;
  const start = Math.floor(now / 60_000) * 60_000 + 60_000;
  const midnight = Math.floor(start / 86_400_000) * 86_400_000;
  for (let day = 0; day < 366 * 5; day += 1) {
    const date = new Date(midnight + day * 86_400_000);
    // Cron takes either one when both the day and the weekday are limited.
    const [monthDay, weekDay] = [days.has(date.getUTCDate()), weekdays.has(date.getUTCDay())];
    const match = parts[2] !== '*' && parts[4] !== '*' ? monthDay || weekDay : monthDay && weekDay;
    if (!months.has(date.getUTCMonth() + 1) || !match) continue;
    for (const hour of [...hours].sort((a, b) => a - b)) for (const minute of [...minutes].sort((a, b) => a - b)) {
      const at = date.getTime() + (hour * 60 + minute) * 60_000;
      if (at >= start) return at;
    }
  }
  return null;
}

export function readSchedules(checkout: string) {
  const folder = join(checkout, '.github', 'workflows');
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((file) => /\.ya?ml$/.test(file)).flatMap((file) => {
    const text = readFileSync(join(folder, file), 'utf8');
    const name = clean(text.match(/^name:\s*["']?(.+?)["']?\s*$/m)?.[1] ?? file, 60);
    return [...text.matchAll(/^\s*-\s*cron:\s*["']?([^"'#\r\n]+)/gm)].map(([, cron]) => ({ name, cron: cron.trim() }));
  });
}
