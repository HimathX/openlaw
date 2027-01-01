// data/law/*.jsonl -> data/openlaw.sql (the whole database as SQL, for Cloudflare D1 or any SQLite)
import { readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('../data/', import.meta.url);
const rows = (f: string) => readFileSync(new URL(`law/${f}.jsonl`, dir), 'utf8').trim().split('\n').map(l => JSON.parse(l));
const names: Record<string, string[]> = JSON.parse(readFileSync(new URL('law/names.json', dir), 'utf8'));
const acts = rows('acts'), sections = rows('sections'), amendments = rows('amendments');

// Checks. A bad data file must stop the build.
const actIds = new Set(acts.map(a => a.act_id)), ids = new Set(sections.map(s => s.section_id.toLowerCase()));
const check = (ok: unknown, msg: string) => { if (!ok) throw new Error(msg); };
check(ids.size === sections.length, 'two sections share an ID');
for (const s of sections) { check(s.body.trim(), `no text: ${s.section_id}`); check(actIds.has(s.act_id), `unknown Act: ${s.section_id}`); }
for (const a of amendments) {
  check(actIds.has(a.section_id.split('/')[0]), `amendment to an unknown Act: ${a.section_id}`);
  check(!a.wording || ids.has(a.wording.toLowerCase()), `amendment wording not found: ${a.wording}`);
}
for (const id of Object.keys(names)) check(actIds.has(id), `common name for an unknown Act: ${id}`);

const count = (id: string) => sections.filter(s => s.act_id === id).length;
for (const a of acts) { const i = sections.findIndex(s => s.act_id === a.act_id); check(count(a.act_id) && sections.slice(i, i + count(a.act_id)).every(s => s.act_id === a.act_id), `sections are missing or not together: ${a.act_id}`); }

const q = (v: unknown) => v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : typeof v === 'boolean' ? String(+v) : `'${String(v).replaceAll("'", "''")}'`;
const insert = (table: string, v: unknown[]) => `INSERT INTO ${table} VALUES(${v.map(q).join(',')});`;
const sql = [
  ...['search', 'amendments', 'sections', 'acts'].map(t => `DROP TABLE IF EXISTS ${t};`),
  `CREATE TABLE acts(id TEXT PRIMARY KEY, kind TEXT, title TEXT, label TEXT, year INT, names TEXT, long_title TEXT, missing TEXT, n INT, first INT);`,
  `CREATE TABLE sections(n INTEGER PRIMARY KEY, id TEXT UNIQUE COLLATE NOCASE, act_id TEXT, part TEXT, number TEXT, heading TEXT, body TEXT, notes TEXT);`,
  `CREATE INDEX sections_act ON sections(act_id, n);`,
  `CREATE TABLE amendments(section_id TEXT COLLATE NOCASE, by_act TEXT, by_section TEXT, year INT, operation TEXT, marked INT, wording TEXT, sure INT);`,
  `CREATE INDEX amendments_section ON amendments(section_id);`,
  `CREATE VIRTUAL TABLE search USING fts5(act, part, heading, body, content='', tokenize='porter unicode61');`,
  ...acts.map(a => insert('acts', [a.act_id, a.kind, a.title, a.label, a.year, (names[a.act_id] ?? []).join('|'), a.long_title, a.missing.join(', '), count(a.act_id), sections.findIndex(s => s.act_id === a.act_id) + 1])),
  ...sections.map((s, i) => insert('sections', [i + 1, s.section_id, s.act_id, s.part, s.number, s.heading, s.body, s.notes.join(' ')])),
  ...amendments.map(a => insert('amendments', [a.section_id, a.by, a.by_section, a.year, a.operation, a.marked, a.wording, a.sure])),
  `INSERT INTO search(rowid, act, part, heading, body) SELECT s.n, a.title || ' ' || replace(a.names, '|', ' '), s.part, s.heading, s.body FROM sections s JOIN acts a ON a.id = s.act_id WHERE a.kind = 'principal';`,
];
writeFileSync(new URL('openlaw.sql', dir), sql.join('\n') + '\n');
console.log(`${acts.length} Acts, ${sections.length} sections, ${amendments.length} amendments. Longest statement: ${Math.max(...sql.map(s => s.length))} characters (D1 allows 100,000).`);
