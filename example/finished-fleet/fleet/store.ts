// What the fleet knows beyond hc's own status: pulses and questions.
// It is one JSON document in hc, so every agent and the view see a change at once.
import { basename } from 'node:path';
import { isReady, sendText } from './hc.ts';
import type { FirstMessage, Hc, Question, Store } from './types.ts';

const EMPTY: Store = { pulses: {}, questions: [], nextQuestion: 1, firstMessages: {}, usage: {} };
const KEEP_ANSWERED = 30;
const MAX_TEXT = 600;

/** One name per repo. It labels the agents, starts their names and names the document. hc allows 32 characters. */
export const fleetName = (checkout: string) =>
  basename(checkout).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 17) || 'main';
export const docName = (fleet: string) => `fleet-${fleet}`;

/** Removes control characters, so that text from an agent cannot move the cursor or fake a line. */
export const clean = (text: unknown, max = MAX_TEXT) =>
  String(text ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max);

export async function readStore(hc: Hc, fleet: string): Promise<{ store: Store; version: number }> {
  const { value, version } = await hc.call('doc.get', { name: docName(fleet) });
  return { store: { ...structuredClone(EMPTY), ...value }, version };
}

/** Reads, changes and writes. When someone else wrote first, it does all of it again. */
export async function updateStore<Result>(hc: Hc, fleet: string, change: (store: Store) => Result): Promise<Result> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const { store, version } = await readStore(hc, fleet);
    const result = change(store);
    try {
      await hc.call('doc.set', { name: docName(fleet), value: store, version });
      return result;
    } catch (error: any) {
      if (error.kind !== 'conflict') throw error;
      await new Promise((done) => setTimeout(done, 5 + Math.random() * 40));
    }
  }
  throw new Error('Too many agents write at the same time. Try again.');
}

export function setPulse(store: Store, agent: string, { step, text, progress }: { step: string; text: string; progress?: number }, now = Date.now()) {
  if (progress !== undefined && !(progress >= 0 && progress <= 100)) throw new Error('--progress is a number from 0 to 100');
  store.pulses[agent] = {
    step: clean(step, 20),
    text: clean(text, 200),
    progress: progress ?? store.pulses[agent]?.progress ?? null,
    at: now,
  };
}

export function addQuestion(store: Store, { from, terminal, question, why, options, onlyUser = false }: {
  from: string; terminal: string; question: string; why?: string; options: string[]; onlyUser?: boolean;
}, now = Date.now()) {
  if (!clean(question)) throw new Error('Write the question');
  if (options.length < 2 || options.length > 4) throw new Error('Give 2 to 4 options with --option "Choice: what it does"');
  const id = `Q${store.nextQuestion}`;
  store.nextQuestion += 1;
  store.questions.push({
    id, from, terminal, question: clean(question), why: clean(why),
    options: options.map((option) => {
      const [label, ...effect] = clean(option).split(': ');
      return { label, effect: effect.join(': ') };
    }),
    askedAt: now, onlyUser, by: null, answer: null, answeredAt: null, delivered: false,
  });
  return id;
}

/** `answer` is the number of an option or free text. The lead answers by rule, and the user can change that answer. */
export function answerQuestion(store: Store, id: string, answer: string, { by = 'user', now = Date.now() }: { by?: 'user' | 'rule'; now?: number } = {}): Question {
  const question = store.questions.find((item) => item.id === id);
  if (!question) throw new Error(`There is no question ${id}`);
  if (by === 'rule' && question.onlyUser) throw new Error(`Only the user can answer ${id}`);
  if (question.answer && !(by === 'user' && question.by === 'rule')) throw new Error(`${id} already has the answer "${question.answer}"`);
  const text = clean(answer);
  const option = /^\d$/.test(text) ? question.options[Number(text) - 1] : null;
  if (!text || (/^\d$/.test(text) && !option)) throw new Error('Give the number of an option, or text');
  question.answer = option ? option.label : text;
  Object.assign(question, { answeredAt: now, by, delivered: false });
  const answered = store.questions.filter((item) => item.answer && item.delivered);
  const old = new Set(answered.slice(0, Math.max(0, answered.length - KEEP_ANSWERED)));
  store.questions = store.questions.filter((item) => !old.has(item));
  return { ...question };
}

/** Types the answer into the agent that asked. The watchdog tries again when this fails. */
export async function deliverAnswer(hc: Hc, fleet: string, question: Question) {
  await sendText(hc, question.terminal, `Answer from the ${question.by === 'rule' ? 'lead' : 'user'} to ${question.id} "${question.question}": ${question.answer}`);
  await updateStore(hc, fleet, (store) => {
    const item = store.questions.find(({ id }) => id === question.id);
    if (item) item.delivered = true;
  });
}

/** Sends an agent its role and task as soon as it is ready. Returns false while it is not. */
export async function deliverFirstMessage(hc: Hc, fleet: string, address: string, { text, quiet }: FirstMessage) {
  const terminal = await hc.call('terminal.get', { terminal: address });
  if (terminal.state === 'live' && !isReady(terminal, quiet)) return false;
  if (terminal.state === 'live') await sendText(hc, address, text);
  await updateStore(hc, fleet, (store) => { delete store.firstMessages[address]; });
  return true;
}
