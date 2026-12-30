// fleet.config.json says which agent plays which role and how to start it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentConfig, Config } from './types.ts';

/** Your own file in the repo, else the one next to this code. */
const HERE = fileURLToPath(new URL('../', import.meta.url));
const find = (checkout: string, ...path: string[]) => (existsSync(join(checkout, ...path)) ? join(checkout, ...path) : join(HERE, ...path));

const DEFAULTS = { builders: 3, stalledMinutes: 15 };

export function readConfig(checkout: string): Config {
  return { ...DEFAULTS, ...JSON.parse(readFileSync(find(checkout, 'fleet.config.json'), 'utf8')) };
}

export function agentFor(config: Config, role: string, override?: string) {
  const name = override ?? config.roles[role] ?? config.roles.default;
  if (!config.agents[name]) throw new Error(`fleet.config.json has no agent "${name}". It has: ${Object.keys(config.agents).join(', ')}`);
  return name;
}

/** The start command and the instructions for a role. `text` is the content of roles/<role>.md. */
export function parseRole(text: string, agent: AgentConfig) {
  const [, header, body] = text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? [];
  if (!body) throw new Error('A role file starts with a header between two lines of ---');
  return { command: /^readOnly: true$/m.test(header) ? agent.readOnly ?? agent.command : agent.command, instructions: body.trim() };
}

export function readRole(checkout: string, config: Config, role: string, override?: string) {
  const agent = agentFor(config, role, override);
  let text: string;
  try { text = readFileSync(find(checkout, 'roles', `${role}.md`), 'utf8'); } catch {
    throw new Error(`There is no role "${role}" in the roles folder`);
  }
  return { agent, ...parseRole(text, config.agents[agent]) };
}
