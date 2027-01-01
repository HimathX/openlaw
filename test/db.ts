// The built SQL in Node's own SQLite, with the small part of the D1 interface that the tools use.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Db } from '../src/tools.ts';

export const sqlite = new DatabaseSync(':memory:');
sqlite.exec('BEGIN;' + readFileSync(new URL('../data/openlaw.sql', import.meta.url), 'utf8') + 'COMMIT;');
export const db: Db = { prepare: sql => ({ bind: (...v) => ({ all: async <T>() => ({ results: sqlite.prepare(sql).all(...v as string[]) as T[] }) }) }) };
