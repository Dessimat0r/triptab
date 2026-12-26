import { readFile } from 'node:fs/promises';

export async function installAllocationSidecar(database: D1Database) {
  const sql = await readFile(new URL('../fixtures/allocation-revision-sidecar.sql', import.meta.url), 'utf8');
  await database.batch(sql.split('--> statement-breakpoint').map(part => database.prepare(part.trim())));
}
