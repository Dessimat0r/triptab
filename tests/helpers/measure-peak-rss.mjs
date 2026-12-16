// Runs a child Node process and samples its peak RSS (VmHWM, Linux /proc) until it exits. Used to measure
// tests/helpers/offer-containment-stress.ts: node tests/helpers/measure-peak-rss.mjs --max-old-space-size=128 --import tsx tests/helpers/offer-containment-stress.ts reported
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
const [, , ...args] = process.argv;
const start = performance.now();
const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
let out = '', err = '', peak = 0;
child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
const timer = setInterval(() => { try { const m = /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${child.pid}/status`, 'utf8')); if (m) peak = Math.max(peak, +m[1]); } catch {} }, 20);
child.on('exit', (code, signal) => {
  clearInterval(timer);
  const oom = /heap out of memory|Reached heap limit/.test(err);
  console.log(JSON.stringify({ args: args.filter(a => !a.startsWith('/')).join(' '), exit: code ?? signal, oom, wallMs: Math.round(performance.now() - start), peakRssMiB: Math.round(peak / 1024), result: out.trim().split('\n').pop() }));
});
