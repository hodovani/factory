// The shapes that several files share.
export type Status = 'idle' | 'working' | 'done' | 'blocked' | 'error';
export type Health = 'asks' | 'blocked' | 'crashed' | 'error' | 'stalled' | 'working' | 'finished' | 'unknown';

/** A terminal, as hc describes it. Only the fields that the fleet uses. */
export interface Terminal {
  address: string;
  name?: string | null;
  state: 'live' | 'finished';
  status?: { state: Status; msg?: string } | null;
  records?: Record<string, { kind?: string; state?: Status; msg?: string }>;
  labels?: { fleet?: string; role?: string; agent?: string; task?: string };
  parent?: string | null;
  cwd?: string;
  /** How many turns the agent finished. */
  turn?: number;
  reason?: string;
  exit_code?: number | null;
  created_ms?: number;
  status_ms?: number;
  finished_ms?: number;
}

export interface Task {
  id: string;
  title: string;
  done: boolean;
  parallel: boolean;
  held: string | null;
  after: string[];
  spec?: string;
  file?: string;
}

export interface Pulse { step: string; text: string; progress: number | null; at: number }

export interface Question {
  id: string;
  from: string;
  terminal: string;
  question: string;
  why: string;
  options: { label: string; effect: string }[];
  askedAt: number;
  onlyUser: boolean;
  by: 'user' | 'rule' | null;
  answer: string | null;
  answeredAt: number | null;
  delivered: boolean;
}

/** The role and the task, kept until the agent is ready for them. */
export interface FirstMessage { text: string; quiet: boolean; at?: number }

export interface Store {
  pulses: Record<string, Pulse>;
  questions: Question[];
  nextQuestion: number;
  firstMessages: Record<string, FirstMessage>;
  usage: Record<string, any>;
}

export interface Pr {
  number: number;
  title: string;
  branch: string | null;
  state: string;
  mergedAt: number | null;
  ci: { passed: number; failed: number; running: number };
  next: string;
}

export interface AgentConfig { command: string; readOnly?: string; ready?: 'quiet' }

export interface Config {
  roles: Record<string, string>;
  agents: Record<string, AgentConfig>;
  builders: number;
  stalledMinutes: number;
}

/** A connection to hc. */
export interface Hc {
  readonly lost: boolean;
  call(method: string, params?: object): Promise<any>;
  close(): void;
}
