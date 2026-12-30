// Checks the tools. Changes nothing on the computer.
import { agentFor } from './config.ts';
import { run, succeeds } from './git.ts';
import type { Config } from './types.ts';

export function setup({ config }: { config: Config }) {
  let missing = 0;
  const report = (ok: unknown, name: string, help: string) => { if (!ok) missing += 1; console.log(`${ok ? 'ok      ' : 'missing '} ${name}${ok ? '' : `  ${help}`}`); };
  report(Bun.semver.satisfies(Bun.version, '>=1.3.0'), 'bun 1.3 or newer', 'Update it with: bun upgrade');
  report(Bun.which('git'), 'git', 'Install it from https://git-scm.com');
  report(Bun.which('hc'), 'hc', 'Install herdr-core: https://github.com/herdrdev/herdr-core');
  const used = [...new Set(['lead', 'builder', 'reviewer', 'critic'].map((role) => agentFor(config, role)))];
  for (const name of used) report(Bun.which(config.agents[name].command.split(' ')[0]), name, 'Install it, or choose another agent in fleet.config.json');
  const others = Object.keys(config.agents).filter((name) => !used.includes(name) && Bun.which(config.agents[name].command.split(' ')[0]));
  if (others.length) console.log(`found    ${others.join(', ')}  not used yet. You can give them a role in fleet.config.json`);
  const gh = Bun.which('gh');
  if (!gh) console.log('optional gh  Install the GitHub CLI to see issues and pull requests: https://cli.github.com');
  else if (!succeeds(() => run('gh', ['auth', 'status']))) console.log('optional gh  Log in with: gh auth login');
  else console.log('ok       gh');
  console.log(missing ? `\n${missing} missing. Install them and run this again.` : '\nReady. See the view with made-up data: bun fleet view --demo');
  return missing === 0;
}
