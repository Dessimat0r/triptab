import { readFileSync } from 'node:fs';

const [file, engine] = process.argv.slice(2);
if (!file || !['chromium', 'webkit'].includes(engine)) {
  throw new Error('Usage: node scripts/check-browser-coverage.mjs REPORT.json chromium|webkit');
}
const report = JSON.parse(readFileSync(file, 'utf8'));
const projects = new Map([[engine, 0], [`offline-${engine}`, 0]]);
if (engine === 'webkit') projects.set('mobile-webkit', 0);
const required = [
  [
    'cached-client.spec.ts',
    'control: without the boundary the previous bundle settles the BOGOF receipt at gross prices (£6.75, not £3.75)',
    'online'
  ],
  [
    'cached-client.spec.ts',
    'the previous bundle shows no amounts or suggestions from the new server, and cannot record a payment',
    'online'
  ],
  [
    'cached-client.spec.ts',
    'a previous bundle opened before the release keeps only its pre-release amounts, labelled, and its payment is refused',
    'online'
  ],
  [
    'offline-cold-start.spec.ts',
    'an open old bundle cannot overwrite or discard recovery after a same-origin upgrade',
    'offline'
  ],
  [
    'offline-cold-start.spec.ts',
    'OPUS-09 real sign-out warning and photo queue isolate a different account',
    'offline'
  ],
  [
    'offline-cold-start.spec.ts',
    'OPUS-09 stale offline form rejects prior account after acknowledged sign-out and switch',
    'offline'
  ],
  ...['current', 'previous', 'immediately preceding'].map(label => [
    'cached-client.spec.ts',
    `the ${label} format-5 client can read and edit metadata with an allocation sidecar present`,
    'online',
  ]),
];
const passed = new Set();
function visit(suites) {
  for (const suite of suites) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        if (!projects.has(test.projectName)) {
          throw new Error(`Unexpected project: ${test.projectName}`);
        }
        if (test.expectedStatus !== 'passed' || test.status !== 'expected'
          || test.results.length !== 1 || test.results[0].status !== 'passed') {
          throw new Error(`Browser acceptance case did not pass: ${test.projectName} / ${spec.title}`);
        }
        projects.set(test.projectName, projects.get(test.projectName) + 1);
        passed.add(JSON.stringify([spec.file.split('/').at(-1), spec.title, test.projectName]));
      }
    }
    visit(suite.suites ?? []);
  }
}
visit(report.suites);
for (const [path, title, project] of required) {
  const projectName = project === 'offline' ? `offline-${engine}` : engine;
  if (!passed.has(JSON.stringify([path, title, projectName]))) {
    throw new Error(`Required browser compatibility case missing: ${projectName} / ${title}`);
  }
}
if (engine === 'webkit' && !passed.has(JSON.stringify([
  'mobile-webkit.spec.ts', 'iPhone touch navigation opens and closes the expense editor', 'mobile-webkit',
]))) {
  throw new Error('Required iPhone WebKit emulation case missing');
}
const total = [...projects.values()].reduce((sum, count) => sum + count, 0);
// Baseline: exact merged package 1.1 head, Actions run 50061009433.
// Deliberate reductions require a reviewed evidence-backed floor change.
if (projects.get(engine) < 398 || projects.get(`offline-${engine}`) < 6) {
  throw new Error(`Browser acceptance coverage dropped: ${JSON.stringify(Object.fromEntries(projects))}`);
}
console.log(`Browser acceptance: ${total} passed (${[...projects].map(([project, count]) => `${project}: ${count}`).join(', ')})`);
