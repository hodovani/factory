// The live view: draws the model, reads keys, answers questions and opens agents.
import { spawn } from 'node:child_process';
import { emitKeypressEvents } from 'node:readline';
import { openHc } from './hc.ts';
import { itemsOf, renderFrame } from './render.ts';
import { answerQuestion, clean, deliverAnswer, updateStore } from './store.ts';

export interface ViewState { selected: string | null; typing: { id: string; text: string } | null; notice: string }
export interface Key { name?: string; sequence?: string; ctrl?: boolean; meta?: boolean; shift?: boolean }

/** One key in, the next state and an optional action out. */
export function pressKey(state: ViewState, key: Key, items: any[]): { state: ViewState; action?: any } {
  const index = items.findIndex((item) => item.key === state.selected);
  const item = items[index];
  if (key.ctrl && key.name === 'c') return { state, action: { kind: 'quit' } };
  if (state.typing) {
    if (key.name === 'escape') return { state: { ...state, typing: null, notice: '' } };
    if (key.name === 'backspace') return { state: { ...state, typing: { ...state.typing, text: [...state.typing.text].slice(0, -1).join('') } } };
    if (key.name === 'return') {
      const { id, text } = state.typing;
      return text.trim() ? { state: { ...state, typing: null }, action: { kind: 'answer', id, answer: text } } : { state };
    }
    const text = key.ctrl || key.meta ? '' : clean(` ${key.sequence ?? ''}`) || (key.sequence === ' ' ? ' ' : '');
    return { state: { ...state, typing: { ...state.typing, text: state.typing.text + text } } };
  }
  if (key.name === 'q') return { state, action: { kind: 'quit' } };
  if (key.name === 'tab') {
    const questions = items.filter(({ kind }) => kind === 'question');
    const at = questions.findIndex((question) => question.key === state.selected);
    const next = questions.at(key.shift ? (at < 0 ? -1 : at - 1) : (at + 1) % (questions.length || 1));
    return { state: { ...state, notice: next ? '' : 'No questions', selected: next?.key ?? state.selected } };
  }
  if (key.name === 'escape') return { state: { ...state, notice: '', selected: null } };
  if (key.name === 'down' || key.name === 'j') return { state: { ...state, notice: '', selected: items[Math.min(items.length - 1, index + 1)]?.key ?? null } };
  if (key.name === 'up' || key.name === 'k') return { state: { ...state, notice: '', selected: items[Math.max(0, index - 1)]?.key ?? null } };
  if (key.name === 'return' && item?.kind === 'agent') return { state, action: { kind: 'open', agent: item.agent } };
  if (item?.kind === 'question') {
    if (key.name === 't') return { state: { ...state, notice: '', typing: { id: item.question.id, text: '' } } };
    if (/^[1-4]$/.test(key.sequence ?? '') && item.question.options[Number(key.sequence) - 1]) {
      return { state, action: { kind: 'answer', id: item.question.id, answer: key.sequence } };
    }
  }
  return { state };
}

function footerOf(state: ViewState, items: any[]) {
  if (state.typing) return `${state.typing.id} answer: ${state.typing.text}_ · Enter sends · Esc cancels`;
  const item = items.find(({ key }) => key === state.selected);
  const keys = item?.kind === 'question' ? `1-${item.question.options.length} answer · t type an answer · ` : item ? 'Enter open the agent, Ctrl+\\ come back · ' : '';
  return `${state.notice ? `${state.notice} · ` : ''}${keys}Tab answer a question · ↑↓ select · q quit`;
}

export function runView({ fleet, watch }: { fleet: string; watch: (onChange: (model: any) => void) => { stop(): void } }) {
  const { stdin, stdout } = process;
  let model: any = null;
  let state: ViewState = { selected: null, typing: null, notice: '' };
  let away = false;
  let painted: string[] = [];
  let tick = 0;

  const draw = () => {
    if (away || !model) return;
    let items = itemsOf(model, state.selected);
    // Never move the selection to another question while the person may be about to press a number.
    if (state.selected && !items.some(({ key }) => key === state.selected)) state = { ...state, selected: null };
    if (state.typing && !model.open.some(({ id }) => id === state.typing.id)) state = { ...state, typing: null, notice: 'This question already has an answer' };
    items = itemsOf(model, state.selected);
    const lines = renderFrame(model, { width: Math.max(40, (stdout.columns || 100) - 1), height: Math.max(12, stdout.rows || 40), selected: state.selected, footer: footerOf(state, items), tick });
    // Write only the lines that changed, so that the screen does not flicker.
    const change = lines.map((line, index) => (line === painted[index] ? '' : `\x1b[${index + 1};1H${line}\x1b[K`)).join('');
    painted = lines;
    if (change) stdout.write(change);
  };
  const enter = () => { stdout.write('\x1b[?1049h\x1b[?25l'); stdin.setRawMode(true); stdin.resume(); painted = []; };
  const leave = () => { stdin.setRawMode(false); stdin.pause(); stdout.write('\x1b[?25h\x1b[?1049l'); };

  const watcher = watch((next) => { model = next; draw(); });
  const quit = () => { leave(); watcher.stop(); process.exit(0); };

  const act = async (action: any) => {
    if (action.kind === 'quit') return quit();
    if (action.kind === 'open') {
      away = true;
      leave();
      const child = spawn('hc', ['attach', action.agent.address], { stdio: 'inherit' });
      const back = (notice: string) => { if (!away) return; away = false; state = { ...state, notice }; enter(); draw(); };
      child.on('error', (error) => back(error.message));
      child.on('close', (code) => back(code ? `hc attach ended with code ${code}` : ''));
      return;
    }
    const hc = openHc();
    try {
      const question = await updateStore(hc, fleet, (store) => answerQuestion(store, action.id, action.answer));
      state = { ...state, notice: `${question.id}: ${question.answer}` };
      await deliverAnswer(hc, fleet, question).catch((error) => { state = { ...state, notice: `Saved, not delivered yet: ${error.message}` }; });
    } catch (error) { state = { ...state, notice: error.message }; } finally { hc.close(); }
    draw();
  };

  emitKeypressEvents(stdin);
  stdin.on('keypress', (sequence, key) => {
    if (away || !model) return key?.ctrl && key.name === 'c' ? quit() : undefined;
    const result = pressKey(state, { ...key, sequence: key?.sequence ?? sequence }, itemsOf(model, state.selected));
    state = result.state;
    draw();
    if (result.action) act(result.action);
  });
  stdout.on('resize', () => { stdout.write('\x1b[2J'); painted = []; draw(); });
  setInterval(() => { tick += 1; draw(); }, 150);
  process.on('SIGTERM', quit);
  enter();
  stdout.write('Connecting to hc...');
}
