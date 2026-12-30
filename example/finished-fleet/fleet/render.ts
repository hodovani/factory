// Turns the model into the lines of the fleet view. A line is a list of [style, text] parts. No input or output here.
import type { Host } from './host.ts';
import type { Pr, Question } from './types.ts';

/** A style and a text. */
type Part = string[];
interface Row { item?: any; detail?: boolean; parts: Part[] }

const STYLES: Record<string, string> = { gray: '90', bold: '1', title: '1;33', red: '31', green: '32', yellow: '33', blue: '94', magenta: '35', cyan: '36', name: '1;94', good: '1;32', pick: '7' };
const SPINNER = [...'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'];
const SPARK = [...'▁▂▃▄▅▆▇█'];
const MARKS: Record<string, Part> = { asks: ['yellow', '?'], blocked: ['yellow', '!'], crashed: ['red', '✗'], error: ['red', '✗'], stalled: ['red', '~'], finished: ['blue', '✓'], unknown: ['gray', '•'] };
const HOUR = 3_600_000;

/** The width in the terminal: emoji and Chinese text take two cells. */
export const cells = (text: string) => Bun.stringWidth(text);

export function cut(text: string, width: number) {
  if (cells(text) <= width) return text;
  let used = 0;
  let result = '';
  for (const char of text) {
    const size = cells(char);
    if (used + size > width - 1) break;
    result += char;
    used += size;
  }
  return width > 0 ? `${result}…` : '';
}
const pad = (text: string, width: number) => { const short = cut(text, width); return short + ' '.repeat(Math.max(0, width - cells(short))); };

export function age(ms: number) {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return `${Math.floor(Math.max(0, ms) / 1000)}s`;
  if (minutes < 60) return `${minutes}m`;
  return minutes < 1440 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`;
}
const bar = (part: number, width: number) => { const full = Math.round(Math.min(1, Math.max(0, part)) * width); return ['█'.repeat(full), '░'.repeat(width - full)]; };
const meter = (part: number, width: number, style: string): Part[] => { const [full, rest] = bar(part, width); return [[style, full], ['gray', rest]]; };
const load = (part: number) => (part > 0.9 ? 'red' : part > 0.7 ? 'yellow' : 'green');
const gb = (bytes: number, digits = 0) => (bytes / 2 ** 30).toFixed(digits);
const share = (part: number) => `${Math.round(part * 100)}%`;
const day = (ms: number) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replaceAll(',', '');

const checks = ({ passed, failed, running }: Pr['ci']) => {
  const total = passed + failed + running;
  return total ? `CI ${passed}/${total}${failed ? `, ${failed} failed` : ''}` : 'no CI';
};
const prMark = (pr: Pr): Part => (pr.ci.failed || pr.next === 'has conflicts' ? ['red', '✗'] : pr.ci.running ? ['yellow', '•'] : ['green', '✓']);

export function sparkline(times: number[], now: number) {
  const hours = Array(24).fill(0);
  for (const time of times) { const index = 23 - Math.floor((now - time) / HOUR); if (index >= 0 && index < 24) hours[index] += 1; }
  const peak = Math.max(...hours);
  return { text: hours.map((count) => (count ? SPARK[Math.ceil((count / peak) * 8) - 1] : ' ')).join(''), peak };
}

function mark(agent: any, tick: number): Part { return agent.health === 'working' ? ['green', SPINNER[tick % SPINNER.length]] : MARKS[agent.health]; }

function healthSection(model, now) {
  const count = (state) => model.agents.filter((agent) => agent.health === state).length;
  const rows = [model.hcProblem && `${model.hcProblem}. This is the last known state`, model.taskProblem].filter(Boolean).map((text) => ({ parts: [['red', text]] }));
  if (!model.watchdog) rows.push({ parts: [['yellow', 'The watchdog is off. Start it with: bun fleet up']] });
  for (const { name, windows } of model.usage ?? []) {
    rows.push({ parts: windows ? [['gray', name], ...windows.flatMap((item) => [['gray', ` · ${item.name} `], [item.used >= 90 ? 'red' : item.used >= 70 ? 'yellow' : 'gray', `${Math.round(item.used)}%`], ['gray', item.resetsAt ? ` (${day(item.resetsAt)})` : '']])]
      : [['gray', `${name} usage unknown`]] });
  }
  const crashed = count('crashed') + count('error');
  return { title: 'HEALTH', note: `${crashed} crashed · ${count('stalled')} stalled · watchdog ${model.watchdog ? 'on' : 'off'} · checked ${age(now - (model.checkedAt ?? now))} ago`, alert: crashed + count('stalled') > 0, rows, keep: 1 };
}

function laneRow(agent, now, tick) {
  return { item: { key: `agent:${agent.address}`, kind: 'agent', agent }, parts: [
    ['', '  '], mark(agent, tick), ['bold', ` ${pad(agent.name, 15)} `], ['gray', `${pad(agent.kind, 8)} `], ['green', `${pad(agent.branch ?? '', 14)} `],
    ...(agent.pr ? [['name', `#${agent.pr.number} `], prMark(agent.pr), ['', ` ${checks(agent.pr.ci)}  `]] : []),
    ...(agent.progress === null ? [] : [...meter(agent.progress / 100, 8, 'blue'), ['', ` ${pad(share(agent.progress / 100), 4)} `]]),
    [['asks', 'blocked'].includes(agent.health) ? 'yellow' : ['crashed', 'error', 'stalled'].includes(agent.health) ? 'red' : 'gray',
      ({ asks: 'asks you', blocked: 'needs you, press Enter' })[agent.health] ?? (agent.health === 'working' ? agent.step : agent.health)],
    ['gray', agent.since ? ` ${age(now - agent.since)}` : ''],
  ] };
}

function fleetSection(model, now, tick) {
  const lanes = model.agents.filter((agent) => agent.role !== 'reviewer');
  const active = model.specs.filter((spec) => spec.done < spec.total || lanes.some((agent) => agent.spec === spec.name));
  const shown = active.length ? active : model.specs.slice(-1);
  const home = shown.find((spec) => lanes.some((agent) => agent.spec === spec.name)) ?? shown[0];
  const rows = [];
  const lead = lanes.find((agent) => agent.role === 'lead');
  for (const spec of shown.length ? shown : [null]) {
    if (spec) rows.push({ parts: [['name', `◆ ${spec.name}`], ['gray', ` · ${spec.title} · ${spec.done}/${spec.total} tasks`]] });
    const isHome = spec === home || !spec;
    if (isHome && lead) {
      const row = laneRow(lead, now, tick);
      rows.push({ ...row, parts: [['gray', '└'], ...row.parts.slice(0, 1).map(([style]) => [style, ' ']), ...row.parts.slice(1)] });
    }
    for (const agent of lanes) if (agent !== lead && (agent.spec === spec?.name || (isHome && !shown.some(({ name }) => name === agent.spec)))) rows.push(laneRow(agent, now, tick));
  }
  if (!lanes.length) rows.push({ parts: [['gray', 'No agents yet. Start them with: bun fleet up specs/<name>']] });
  const count = (...states) => model.agents.filter((agent) => states.includes(agent.health)).length;
  return { title: '⚓ FLEET', note: `${count('working')} active · ${count('asks', 'blocked')} need you · ${model.done} of ${model.total} tasks done · ${new Date(now).toLocaleTimeString('en-GB')}`, alert: count('asks', 'blocked') > 0, rows, keep: 5 };
}

function backlogSection({ backlog }) {
  const count = (state) => backlog.filter((task) => task.state === state).length;
  return { title: 'BACKLOG', note: `${count('ready')} ready · ${count('waiting')} waiting · ${count('held')} held`, keep: 2,
    rows: backlog.length ? backlog.map((task) => ({ parts: [[task.state === 'ready' ? 'green' : 'yellow', `${pad(task.state, 7)} `], ['', `${task.id} ${task.title}`], ['gray', task.reason ? ` · ${task.reason}` : '']] }))
      : [{ parts: [['gray', 'Nothing waits']] }] };
}

function questionRow(question: Question, selected: string | null, fleet: string): Row[] {
  const key = `question:${question.id}`;
  const from = question.from.replace(`${fleet}.`, '');
  const rows: Row[] = [{ item: { key, kind: 'question', question }, parts: question.answer
    ? [['green', '✓ '], ['bold', question.id], ['', ` · ${from} · ${question.question}`], ['green', ` · ${question.answer}`], ['yellow', question.delivered ? '' : ' · not delivered yet']]
    : [['yellow', '◇ '], ['bold', question.id], ['', ` · ${from} · `], ['bold', question.question], ['yellow', question.onlyUser ? ' · only you' : '']] }];
  if (selected !== key) return rows;
  if (question.why) rows.push({ detail: true, parts: [['gray', `    ${question.why}`]] });
  question.options.forEach((option, index) => rows.push({ detail: true, parts: [
    ['name', `    ${index + 1} `], ['', option.label], ['gray', option.effect ? ` · ${option.effect}` : ''], ['green', index ? '' : ' · recommended']] }));
  return rows;
}

/** Tab goes through these: open questions first, then answers by rule that the user can change. */
const byRule = (model, now) => model.answered.filter((question) => question.by === 'rule' && now - question.answeredAt < 24 * HOUR);

function questionSection(model, now, selected) {
  const rule = byRule(model, now);
  const mine = model.answered.filter((question) => question.by !== 'rule').slice(-2).reverse();
  const rows = model.open.flatMap((question) => questionRow(question, selected, model.fleet));
  if (!model.open.length) rows.push({ parts: [['gray', 'No open questions']] });
  if (rule.length) rows.push({ parts: [['good', 'Answered by the lead']] }, ...rule.flatMap((question) => questionRow(question, selected, model.fleet)));
  if (mine.length) rows.push({ parts: [['good', 'Answered by you']] }, ...mine.map((question) => ({ parts: questionRow(question, null, model.fleet)[0].parts })));
  return { title: 'QUESTIONS Tab', note: `${model.open.length} open · ${model.answered.length} answered · ${rule.length} by the lead in 24 h`, alert: model.open.length > 0, rows, keep: Math.max(3, 1 + model.open.length) };
}

function pulseSection(model, now, tick) {
  const rows = model.agents.filter((agent) => agent.text || agent.step)
    .map((agent) => ({ parts: [mark(agent, tick), ['bold', ` ${pad(agent.name, 15)}`], ['gray', ' › '], ['', `${agent.step ? `[${agent.step}] ` : ''}${agent.text}`]] }));
  return { title: 'PULSE', note: 'latest from each agent', rows: rows.length ? rows : [{ parts: [['gray', 'No agent said anything yet']] }], keep: 2 };
}

function reviewSection(model, now, tick) {
  const reviewers = model.agents.filter((agent) => agent.role === 'reviewer');
  const reviewed = new Set(reviewers.map((agent) => agent.task));
  const merge = model.agents.filter((agent) => agent.role === 'builder' && agent.health === 'finished' && !reviewed.has(agent.task));
  const rows = [...reviewers.map((agent) => laneRow(agent, now, tick)),
    ...merge.map((agent) => ({ parts: [['', `  ${pad('next', 17)} `], ['green', agent.task ?? agent.name], ['yellow', '  built, waits for the review']] }))];
  return { title: 'REVIEW / MERGE', note: 'reviewers, and tasks that wait for a review', rows: rows.length ? rows : [{ parts: [['gray', 'Nothing to review']] }], keep: 1 };
}

function cronSection({ cron = [] }, now) {
  if (!cron.length) return null;
  return { title: 'CRON', note: `${cron.length} scheduled${cron[0].next ? ` · next in ${age(cron[0].next - now)}` : ''}`, keep: 1,
    rows: cron.map((job) => ({ parts: [['gray', 'github '], ['', `${pad(job.name, 26)} `], ['blue', `${pad(job.cron, 15)} `], ['', pad(job.next ? `in ${age(job.next - now)}` : 'time unknown', 13)],
      ...(job.last ? [job.last.ok === null ? ['yellow', '•'] : job.last.ok ? ['green', '✓'] : ['red', '✗'], ['', ` ${age(now - job.last.at)} ago`]] : [])] })) };
}

function activitySection(model, now) {
  const merged = model.prs.filter((pr) => pr.mergedAt && now - pr.mergedAt < 24 * HOUR).map((pr) => pr.mergedAt);
  const [times, word] = merged.length ? [merged, 'merged'] : [model.commits ?? [], 'commits'];
  const { text, peak } = sparkline(times, now);
  return { title: 'ACTIVITY', note: `${word} in 24 h`, keep: 1, rows: [{ parts: times.length ? [['magenta', text], ['gray', `  ${times.length} ${word} · peak ${peak}/h`]] : [['gray', 'Nothing yet']] }] };
}

function prSection(model) {
  const open = model.prs.filter((pr) => pr.state === 'OPEN');
  if (model.githubProblem && !open.length) return { title: 'OPEN PRS', note: 'GitHub is not available', rows: [{ parts: [['gray', model.githubProblem]] }], keep: 1 };
  return { title: 'OPEN PRS', note: `${open.length} open`, keep: 2, rows: open.length ? open.map((pr) => ({ parts: [
    [pr.next === 'ready to merge' ? 'green' : 'yellow', `${pad(pr.next === 'draft' ? 'WIP' : pr.next, pr.next === 'draft' ? 3 : 17)} `], ['name', `#${pr.number} `], prMark(pr), ['', ` ${pad(checks(pr.ci), 18)} ${pr.title}`]] }))
    : [{ parts: [['gray', 'No open pull requests']] }] };
}

export function buildSections(model, { now = Date.now(), selected = null, tick = 0 } = {}) {
  return [healthSection(model, now), fleetSection(model, now, tick), backlogSection(model), questionSection(model, now, selected), pulseSection(model, now, tick),
    reviewSection(model, now, tick), cronSection(model, now), activitySection(model, now), prSection(model)].filter(Boolean);
}

/** Everything that the arrow keys reach, from top to bottom. */
export const itemsOf = (model, selected = null, now = Date.now()) => buildSections(model, { selected, now }).flatMap((section) => section.rows).flatMap((row) => row.item ?? []);

// On a small screen these go first. The fleet and the questions always stay.
const LEAVE = ['CRON', 'ACTIVITY', 'REVIEW / MERGE', 'PULSE', 'OPEN PRS', 'BACKLOG', 'HEALTH'];

/** Shortens the longest sections until all of them fit. The selected line and its options stay visible. */
export function fit(all: any[], height: number, selected: string | null = null) {
  let sections = all.map((section) => {
    const at = section.rows.findIndex((row) => selected && row.item?.key === selected);
    let last = at;
    while (at >= 0 && section.rows[last + 1]?.detail) last += 1;
    return { ...section, at, last, size: section.rows.length, keep: at < 0 ? section.keep : Math.max(section.keep, last - at + 1) };
  });
  const total = (gap) => sections.reduce((sum, { size, rows }) => sum + 1 + gap + size + (size < rows.length ? 1 : 0), -gap);
  let gap = 1;
  while (total(gap) > height) {
    const longest = sections.filter(({ size, keep }) => size > keep).sort((a, b) => (b.size - b.keep) - (a.size - a.keep))[0];
    const leave = LEAVE.find((title) => sections.some((section) => section.title === title));
    if (longest) longest.size -= 1;
    else if (gap) gap = 0;
    else if (leave) sections = sections.filter(({ title }) => title !== leave);
    else break;
  }
  return { gap, sections: sections.map((section) => {
    const { rows, size, at, last } = section;
    const from = last >= size ? Math.min(at, last - size + 1) : 0;
    return { ...section, rows: [...rows.slice(from, from + size), ...(size < rows.length ? [{ parts: [['gray', `  +${rows.length - size} more`]] }] : [])] };
  }) };
}

export function paint(parts: Part[], width: number, { color = true, pick = false, fill = false } = {}) {
  let left = width;
  let result = '';
  for (const [style, raw] of parts) {
    if (!raw || left <= 0) continue;
    const text = cut(raw, left);
    left -= cells(text);
    const code = [pick && STYLES.pick, STYLES[style]].filter(Boolean).join(';');
    result += color && code ? `\x1b[${code}m${text}\x1b[0m` : text;
  }
  return fill ? result + ' '.repeat(Math.max(0, left)) : result;
}

function headerParts({ host }: { host: Host | null }): Part[] {
  if (!host) return [['gray', 'Reading the computer...']];
  const memory = host.memory.used / host.memory.total;
  const disk = host.disk && host.disk.used / host.disk.total;
  return [['bold', 'cpu '], ...meter(host.cpu, 6, load(host.cpu)), ['', ` ${share(host.cpu).padStart(4)} ${host.cores} cores  `], ['bold', 'ram '], ...meter(memory, 6, load(memory)),
    ['', ` ${gb(host.memory.used, 1)}/${gb(host.memory.total, 1)} GB  `], ...(disk ? [['bold', 'disk '], ['', `${gb(host.disk.used)}/${gb(host.disk.total)} GB `], [load(disk), share(disk)]] : [])];
}

function titleParts(section: any, width: number): Part[] {
  const head = `─ ${section.title} `;
  const note = cut(` ${section.note}`, Math.max(0, width - cells(head) - 4));
  return [['gray', '─ '], ['title', `${section.title} `], ['gray', '─'.repeat(Math.max(2, width - cells(head) - cells(note)))], [section.alert ? 'yellow' : 'gray', note]];
}

const TRAIL = ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta'];
function cat(tick: number, width: number): Part[] {
  const body = '[:::](^.^)';
  const at = Math.floor(tick / 2) % Math.max(1, width - 24);
  return [['', ' '.repeat(at)], ...TRAIL.map((style, index) => [style, (index + Math.floor(tick / 2)) % 2 ? '_-' : '-_']), ['magenta', body.slice(0, 5)], ['bold', body.slice(5)]];
}

/** The whole view. With `height` it is a framed screen of exactly that size, without it a plain text with all lines. */
export function renderFrame(model: any, { width, height = null, color = true, selected = null, footer = '', now = Date.now(), tick = 0 }: {
  width: number; height?: number | null; color?: boolean; selected?: string | null; footer?: string; now?: number; tick?: number;
}): string[] {
  const inner = height ? width - 4 : width;
  const fitted = fit(buildSections(model, { now, selected, tick }), height ? height - 5 : Infinity, selected);
  const lines = [paint(headerParts(model), inner, { color, fill: Boolean(height) })];
  fitted.sections.forEach((section, index) => {
    if (index && fitted.gap) lines.push(' '.repeat(height ? inner : 0));
    lines.push(paint(titleParts(section, inner), inner, { color, fill: Boolean(height) }));
    for (const row of section.rows) lines.push(paint(row.parts, inner, { color, fill: Boolean(height), pick: Boolean(selected) && row.item?.key === selected }));
  });
  if (!height) return lines;
  const body = lines.slice(0, height - 4);
  while (body.length < height - 4) body.push(' '.repeat(inner));
  body.push(paint([['gray', footer]], inner, { color, fill: true }), paint(cat(tick, inner), inner, { color, fill: true }));
  const edge = (text: string) => (color ? `\x1b[90m${text}\x1b[0m` : text);
  const name = cut(` Fleet · ${model.fleet} `, width - 6);
  return [edge(`┌─${name}${'─'.repeat(width - 3 - cells(name))}┐`), ...body.map((line) => `${edge('│')} ${line} ${edge('│')}`), edge(`└${'─'.repeat(width - 2)}┘`)];
}
