#!/usr/bin/env bun
// The one command of the fleet, for people and agents. Run it without arguments for help.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readConfig, readRole } from './config.ts';
import { demoModel } from './demo.ts';
import { addWorktree, baseRef, git, mainCheckout, run, succeeds, worktreeFolder } from './git.ts';
import { openHc, sendText, stateOf } from './hc.ts';
import { deliverMessage, writeOutbox, type AgentMessage } from './messages.ts';
import { renderFrame } from './render.ts';
import { setup } from './setup.ts';
import { buildModel } from './state.ts';
import { answerQuestion, deliverAnswer, deliverFirstMessage, fleetName, updateStore } from './store.ts';
import { readTasks } from './tasks.ts';
import { track } from './track.ts';
import { parseClaude } from './usage.ts';
import { runView } from './view.ts';
import { watchFleet } from './watch.ts';
import { runWatchdog } from './watchdog.ts';
import type { Config, Hc, Terminal } from './types.ts';

const HELP = `bun fleet <command>

For you
  setup                     check the tools
  up [specs/001-name]       start the watchdog and the lead, then open the view
  down                      end all agents of this repo and the watchdog
  backlog                   show the open tasks: ready, held or waiting
  view [--demo] [--once]    open the view. --once prints it one time, also for agents
  answer Q1 2               answer a question with the number of an option, or with text
  track specs/001-name      show the GitHub issues for the tasks. --create makes them

For the lead
  answer Q1 1               answer a simple question by rule. The user sees it and can change it
  start <role> ["text"] [--task T002] [--agent codex]
                            start an agent. A task gets its own worktree
  send t002 "text"          send a message to an agent, and make sure that it arrives
  finish T002               after the merge: tick the task, close its issue, end its agents

For every agent
  pulse <step> "text" [--progress 40]
                            say what you do now
  ask "question" --why "reason" --option "Choice: what it does" --option "..."
                            ask a question. Put your recommendation first. --only-user: the lead cannot answer it
  report "text"             send your result to the lead`;

interface Context { checkout: string; fleet: string; config: Config; caller: string | null }

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** hc can have an older PATH than this terminal, so give the agent this one. */
function agentEnv() {
  // In Git Bash, an inner folder of Git is first on the PATH. Then Claude Code does not find Bash.
  const git = process.platform === 'win32' ? join(run('git', ['--exec-path']), '../../../cmd') : null;
  return { PATH: [git, process.env.PATH].filter(Boolean).join(delimiter) };
}
const sameFleet = (terminal: Terminal, fleet: string) => terminal.labels?.fleet === fleet;

async function start(hc: Hc, { checkout, fleet, config, caller }: Context, [role, text]: string[], { task, agent }: { task?: string; agent?: string }) {
  if (!role) throw new Error('Which role? For example: start builder --task T002');
  if (!task && (role === 'builder' || role === 'reviewer')) throw new Error(`A ${role} needs --task`);
  const found = task && readTasks(checkout).find((item) => item.id === task);
  if (task && !found) throw new Error(`${task} is not in specs/*/tasks.md`);
  const { terminals } = await hc.call('terminal.list');
  if (role === 'builder') {
    const builders = terminals.filter((item) => item.state === 'live' && sameFleet(item, fleet) && item.labels.role === 'builder').length;
    if (builders >= config.builders) throw new Error(`${builders} builders run already. The limit is "builders" in fleet.config.json`);
  }
  const { command, instructions, agent: kind } = readRole(checkout, config, role, agent);
  const cwd = task ? addWorktree(checkout, task) : checkout;
  const name = `${fleet}.${!task ? role : role === 'builder' ? task.toLowerCase() : `${task.toLowerCase()}-${role}`}`;
  const branch = git(checkout, 'branch', '--show-current');
  const instruction = [task && `Your task is ${task} in specs/${found.spec}/tasks.md. The feature branch is ${branch}.`, role === 'reviewer' && `See the change with: git diff ${branch}...${task}`, text].filter(Boolean).join('\n');
  // A new start replaces the old one, so that it does not stay in the view as crashed.
  const { terminals: all } = await hc.call('terminal.list', { all: true });
  for (const old of all.filter((item: Terminal) => item.name === name && item.state === 'finished' && sameFleet(item, fleet))) await hc.call('terminal.rm', { terminal: old.address });
  const { address } = await hc.call('terminal.run', {
    line: command, name, cwd, caller, parent: caller, outlive_parent: true, env: agentEnv(), labels: { fleet, role, agent: kind, ...(task && { task }) },
  });
  console.log(`${name} runs as ${address} in ${cwd}`);
  const message = { text: [instructions, instruction].filter(Boolean).join('\n\n'), quiet: config.agents[kind].ready === 'quiet', at: Date.now() };
  await updateStore(hc, fleet, (store) => { store.firstMessages[address] = message; });
  for (const until = Date.now() + 30_000; Date.now() < until; await sleep(500)) {
    if (await deliverFirstMessage(hc, fleet, address, message)) {
      const terminal = await hc.call('terminal.get', { terminal: address });
      if (terminal.state !== 'live') throw new Error(`${name} ended at once. See why: hc read ${address}`);
      return;
    }
    if (stateOf(await hc.call('terminal.get', { terminal: address })) === 'blocked') break;
  }
  await startWatchdog(hc, { checkout, fleet });
  console.log(`${name} is not ready yet. If it asks you something, answer it in the view: bun fleet view. It gets its task after that.`);
}

async function startWatchdog(hc: Hc, { checkout, fleet }: Pick<Context, 'checkout' | 'fleet'>) {
  const running = async () => (await hc.call('terminal.list')).terminals
    .some((item) => item.state === 'live' && sameFleet(item, fleet) && item.labels.role === 'watchdog');
  if (await running()) return;
  try {
    await hc.call('terminal.run', {
      argv: [process.execPath, fileURLToPath(import.meta.url), 'watchdog'], name: `${fleet}.watchdog`, cwd: checkout,
      no_parent: true, env: agentEnv(), labels: { fleet, role: 'watchdog' },
    });
  } catch (error) { if (!await running()) throw error; } // Another command was faster
}

async function finish(hc: Hc, { checkout, fleet }: Context, [id]: string[]) {
  const task = readTasks(checkout).find((item) => item.id === id);
  if (!task) throw new Error(`${id} is not in specs/*/tasks.md`);
  if (!succeeds(() => git(checkout, 'merge-base', '--is-ancestor', id, 'HEAD'))) throw new Error(`The branch ${id} is not merged into this branch. Merge it first.`);
  if (succeeds(() => git(checkout, 'rev-parse', '--verify', '--quiet', baseRef(id))) && git(checkout, 'rev-parse', baseRef(id)) === git(checkout, 'rev-parse', id)) throw new Error(`The branch ${id} has no commits of its own. Nothing was built.`);
  writeFileSync(task.file, readFileSync(task.file, 'utf8').replace(`- [ ] ${id} `, `- [x] ${id} `));
  git(checkout, 'commit', '--quiet', '-m', `Finish ${id}`, '--', task.file);
  console.log(`ticked ${id} and committed tasks.md`);
  const { terminals } = await hc.call('terminal.list');
  for (const agent of terminals.filter((item) => sameFleet(item, fleet) && item.labels.task === id)) {
    if (agent.state === 'live') await hc.call('terminal.kill', { terminal: agent.address });
    await hc.call('terminal.rm', { terminal: agent.address });
    console.log(`ended ${agent.name ?? agent.address}`);
  }
  const folder = worktreeFolder(checkout, id);
  if (existsSync(folder)) {
    // Without --force, git keeps a worktree that has work in it.
    const removed = succeeds(() => git(checkout, 'worktree', 'remove', folder));
    console.log(removed ? `removed ${folder}` : `kept ${folder}, because it has uncommitted changes or a program uses it`);
  }
  try {
    const issues = JSON.parse(run('gh', ['issue', 'list', '--label', 'fleet', '--limit', '1000', '--json', 'number,title'], checkout));
    const issue = issues.find(({ title }) => title.startsWith(`${id} `));
    if (issue) { run('gh', ['issue', 'close', String(issue.number)], checkout); console.log(`closed #${issue.number}`); }
  } catch { console.log('No GitHub issue was closed'); }
}

async function up(hc: Hc, context: Context, [spec]: string[]) {
  const { checkout, fleet } = context;
  const folder = spec && basename(spec.replace(/[\\/]+$/, ''));
  if (folder && !existsSync(`${checkout}/specs/${folder}/tasks.md`)) throw new Error(`There is no specs/${folder}/tasks.md`);
  if (['main', 'master'].includes(git(checkout, 'branch', '--show-current'))) throw new Error('Make a feature branch first. The lead merges into the current branch');
  const { terminals } = await hc.call('terminal.list');
  const running = (role: string) => terminals.some((item) => item.state === 'live' && sameFleet(item, fleet) && item.labels.role === role);
  await startWatchdog(hc, context);
  if (running('lead')) console.log('The lead runs already');
  else await start(hc, { ...context, caller: null }, ['lead', folder ? `Build specs/${folder}` : 'Read AGENTS.md. Then ask me what to build.'], {});
}

/** Ends the agents of this repo and the watchdog, and nothing else in hc. */
async function down(hc: Hc, { fleet, caller }: Context) {
  if (caller) throw new Error('Only the user can end the fleet');
  const { terminals } = await hc.call('terminal.list');
  const mine = terminals.filter((item: Terminal) => item.state === 'live' && sameFleet(item, fleet));
  // The watchdog first, so that it does not report the others as crashed.
  mine.sort((a: Terminal, b: Terminal) => Number(b.labels?.role === 'watchdog') - Number(a.labels?.role === 'watchdog'));
  for (const { address, name } of mine) { await hc.call('terminal.kill', { terminal: address }); await hc.call('terminal.rm', { terminal: address }); console.log(`ended ${name ?? address}`); }
  if (!mine.length) console.log('No agents are running');
}

/** The name of the agent that runs this command. */
async function self(hc: Hc, caller: string | null): Promise<Terminal> {
  if (!caller) throw new Error('Only an agent in hc can use this command');
  return hc.call('terminal.get', { terminal: caller });
}

async function view(context: Context, { demo, once }: { demo?: boolean; once?: boolean }) {
  const { config, checkout, fleet } = context;
  const live = !once && process.stdout.isTTY && process.stdin.isTTY;
  const print = (model) => console.log(renderFrame(model, { width: process.stdout.columns || 120, color: Boolean(process.stdout.isTTY) }).join('\n'));
  const watch = demo ? (onChange) => {
    const model = demoModel(config);
    setImmediate(() => onChange(model));
    return { stop() {} };
  } : (onChange) => watchFleet({ checkout, fleet, onChange });
  if (live) return runView({ fleet, watch });
  if (demo) return print(demoModel(config));
  let last = null;
  const watcher = watch((model) => { last = model; });
  await new Promise((done) => setTimeout(done, 2500));
  watcher.stop();
  print(last);
  process.exit(0);
}

function agentMessage(command: 'pulse' | 'ask' | 'report', rest: string[], values: any): AgentMessage {
  if (command === 'report') return { kind: 'report', text: rest.join(' ') };
  if (command === 'ask') return { kind: 'ask', question: rest[0], why: values.why, options: values.option ?? [], onlyUser: values['only-user'] };
  if (rest.length !== 2) throw new Error('Use: pulse <step> "text" [--progress 40]');
  return { kind: 'pulse', step: rest[0], text: rest[1], progress: values.progress === undefined ? undefined : Number(values.progress) };
}

async function main() {
  const { positionals: [command, ...rest], values } = parseArgs({
    allowPositionals: true,
    options: {
      task: { type: 'string' }, agent: { type: 'string' }, progress: { type: 'string' }, why: { type: 'string' }, option: { type: 'string', multiple: true },
      'only-user': { type: 'boolean' }, demo: { type: 'boolean' }, once: { type: 'boolean' }, create: { type: 'boolean' },
    },
  });
  if (!command || command === 'help') return console.log(HELP);
  let checkout: string;
  try { checkout = mainCheckout(); } catch {
    // The check and the demo also work before Git is ready.
    if (command !== 'setup' && !values.demo) throw new Error('This is not a Git repo, or Git is not installed. Run: bun fleet setup');
    checkout = fileURLToPath(new URL('../', import.meta.url));
  }
  const context: Context = { checkout, fleet: fleetName(checkout), config: readConfig(checkout), caller: process.env.HC_TERMINAL_ID ?? null };
  const { fleet, caller, config } = context;
  if (command === 'setup') { if (!setup({ config })) process.exitCode = 1; return; }
  if (command === 'view') return view(context, values);
  if (command === 'watchdog') return runWatchdog({ checkout, fleet });
  if (command === 'backlog') {
    const { backlog } = buildModel({ terminals: [], store: { pulses: {}, questions: [] }, tasks: readTasks(checkout), fleet, config });
    return console.log(backlog.map((task) => `${task.state.padEnd(7)} ${task.id} ${task.title}${task.reason && ` · ${task.reason}`}`).join('\n') || 'No open tasks');
  }
  if (command === 'track') {
    const spec = basename((rest[0] ?? '').replace(/[\\/]+$/, ''));
    const tasks = readTasks(checkout).filter((task) => task.spec === spec);
    if (!tasks.length) throw new Error('Name a spec with tasks, for example: track specs/001-name');
    return track({ checkout, spec, tasks, create: values.create });
  }
  const hc = openHc();
  try {
    if (command === 'up') await up(hc, context, rest);
    else if (command === 'start') await start(hc, context, rest, values);
    else if (command === 'down') await down(hc, context);
    else if (command === 'finish') await finish(hc, context, rest);
    else if (command === 'pulse' || command === 'ask' || command === 'report') {
      const message = agentMessage(command, rest, values);
      try {
        const answer = await deliverMessage(hc, fleet, await self(hc, caller), message);
        if (answer) console.log(answer);
      } catch (error) {
        // The sandbox of the agent can block hc. The watchdog takes the message from the worktree.
        if (!hc.lost || !caller) throw error;
        writeOutbox(git(process.cwd(), 'rev-parse', '--show-toplevel'), caller, message);
        console.log(`The watchdog delivers this ${command} in some seconds.${command === 'ask' ? ' End your turn now. The answer comes as a message.' : ''}`);
      }
    } else if (command === 'claude-status') {
      // Claude Code calls this as its status line and gives the usage of the plan.
      const input = JSON.parse(readFileSync(0, 'utf8'));
      const windows = parseClaude(input);
      if (windows) await updateStore(hc, fleet, (store) => { store.usage.claude = { windows, at: Date.now() }; });
      console.log([input.model?.display_name, ...(windows ?? []).map(({ name, used }) => `${name} ${Math.round(used)}%`)].filter(Boolean).join(' · '));
    } else if (command === 'send') {
      const { terminals } = await hc.call('terminal.list');
      const agent = terminals.find((item: Terminal) => item.state === 'live' && sameFleet(item, fleet) && [item.address, item.name, item.name?.replace(`${fleet}.`, '')].includes(rest[0]));
      if (!agent || !rest[1]) throw new Error('Use: send <agent> "text", for example: send t002 "Fix the failing test"');
      await sendText(hc, agent.address, rest.slice(1).join(' '));
      console.log('sent');
    } else if (command === 'answer') {
      const terminal = caller && await hc.call('terminal.get', { terminal: caller }).catch(() => null);
      const role = terminal && sameFleet(terminal, fleet) ? terminal.labels.role : null;
      if (role && role !== 'lead') throw new Error('Only the lead and the user can answer');
      const question = await updateStore(hc, fleet, (store) => answerQuestion(store, rest[0], rest.slice(1).join(' '), { by: role ? 'rule' : 'user' }));
      await deliverAnswer(hc, fleet, question);
      console.log(`${question.from} got the answer: ${question.answer}`);
    } else throw new Error(`Unknown command: ${command}\n\n${HELP}`);
  } finally { hc.close(); }
  if (command === 'up') await view(context, {});
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
