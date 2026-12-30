import { cpus, freemem, totalmem } from 'node:os';
import { statfs } from 'node:fs/promises';

const sample = () => cpus().reduce((sum, { times }) => {
  const total = Object.values(times).reduce((a, b) => a + b, 0);
  return { busy: sum.busy + total - times.idle, total: sum.total + total };
}, { busy: 0, total: 0 });

export interface Host { cpu: number; cores: number; memory: { used: number; total: number }; disk: { used: number; total: number } | null }

export function followHost({ cwd, onChange, everyMs = 5000 }: { cwd: string; onChange: (host: Host) => void; everyMs?: number }) {
  let last = sample();
  const read = async () => {
    const now = sample();
    const cpu = now.total > last.total ? (now.busy - last.busy) / (now.total - last.total) : 0;
    last = now;
    const disk = await statfs(cwd).catch(() => null);
    onChange({ cpu, cores: cpus().length, memory: { used: totalmem() - freemem(), total: totalmem() }, disk: disk ? { used: (disk.blocks - disk.bavail) * disk.bsize, total: disk.blocks * disk.bsize } : null });
  };
  const timer = setInterval(read, everyMs);
  setTimeout(read, 300);
  return () => clearInterval(timer);
}
