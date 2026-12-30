// Runs in hc without a person. It tells the lead about agents that need it, and delivers answers again.
import { openHc, sendText } from './hc.ts';
import { deliverOutboxes } from './messages.ts';
import { incidents, type Incident } from './state.ts';
import { deliverAnswer, deliverFirstMessage } from './store.ts';
import { watchFleet } from './watch.ts';

type Memory = Map<string, { seen: number; sent: boolean }>;

/** Returns the incidents to send now: seen for `waitMs`, and not sent before. */
export function dueIncidents(memory: Memory, list: Incident[], now: number, waitMs: number) {
  const keys = new Set(list.map(({ key }) => key));
  for (const key of memory.keys()) if (!keys.has(key)) memory.delete(key);
  for (const { key } of list) if (!memory.has(key)) memory.set(key, { seen: now, sent: false });
  return list.filter(({ key }) => !memory.get(key).sent && now - memory.get(key).seen >= waitMs);
}

export function runWatchdog({ checkout, fleet, waitMs = 60_000, everyMs = 5000 }: { checkout: string; fleet: string; waitMs?: number; everyMs?: number }) {
  const memory: Memory = new Map();
  const say = (text: string) => console.log(`${new Date().toLocaleTimeString()}  ${text}`);
  const watch = watchFleet({ checkout, fleet, details: false, onChange() {} });
  let hc = openHc();
  say(`watching ${fleet}`);
  const tick = async () => {
    const model = watch.model();
    if (model.known && !model.hcProblem) {
      if (hc.lost) hc = openHc();
      await deliverOutboxes(hc, fleet, say).catch((error) => say(error.message));
      for (const question of model.answered.filter((item) => !item.delivered && Date.now() - item.answeredAt > 15_000)) {
        await deliverAnswer(hc, fleet, question).then(() => say(`delivered ${question.id}`), (error) => say(`${question.id}: ${error.message}`));
      }
      for (const [address, message] of Object.entries(model.store.firstMessages)) {
        if (Date.now() - message.at < 40_000) continue; // "start" still tries it itself
        await deliverFirstMessage(hc, fleet, address, message).then((sent) => sent && say(`${address} got its task`), (error) => say(error.message));
      }
      const due = dueIncidents(memory, incidents(model), Date.now(), waitMs);
      const lead = model.agents.find((agent) => agent.role === 'lead');
      // An agent at a permission question must not get text: the text could answer it.
      if (due.length && lead && !['blocked', 'asks', 'crashed'].includes(lead.health)) {
        await sendText(hc, lead.address, `Fleet watchdog: ${due.map(({ text }) => text).join(' ')}`)
          .then(() => { for (const { key, text } of due) { memory.get(key).sent = true; say(text); } }, (error) => say(error.message));
      }
    }
    setTimeout(tick, everyMs);
  };
  tick();
}
