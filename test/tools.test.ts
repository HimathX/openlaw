import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTools } from '../src/tools.ts';
import { db, sqlite } from './db.ts';

const t = makeTools(db);
const rows = (sql: string) => sqlite.prepare(sql).all() as Record<string, any>[];
const one = (query: string, act?: string) => t.search({ searches: [{ query, ...(act ? { act } : {}) }] });

test('every section can be read, and its text is exactly the stored text', async () => {
  for (const s of rows('SELECT id, body FROM sections')) {
    let got = '', part = 1, of = 1;
    do {
      const { text, isError } = await t.read({ ids: [s.id], part });
      assert.ok(!isError, s.id); assert.ok(text.length <= 20_000, `${s.id} is too long: ${text.length}`);
      of = +(text.match(/\n\[Part \d+ of (\d+)\./)?.[1] ?? 1);
      const body = text.slice(text.indexOf('\n', text.indexOf(`[${s.id}]`)) + 1);
      const want = s.body.replace(got, '').trimStart(), end = of > 1 ? body.indexOf('\n[Part ') : Math.min(want.length, body.length);
      got += (got && !got.endsWith(' ') ? ' ' : '') + body.slice(0, end);
    } while (++part <= of);
    assert.equal(got.replace(/\s+/g, ' ').trim(), s.body.replace(/\s+/g, ' ').trim(), s.id);
  }
});

test('reading an amended section always lists every amending Act', async () => {
  for (const s of rows(`SELECT DISTINCT section_id id FROM amendments WHERE section_id IN (SELECT id FROM sections)`)) {
    const { text } = await t.read({ ids: [s.id] });
    for (const a of rows(`SELECT DISTINCT by_act FROM amendments WHERE section_id = '${s.id}' AND by_act IS NOT NULL`)) {
      const [no, year] = a.by_act.split('-');
      assert.ok(text.includes(`No. ${no} of ${year}`), `${s.id} does not show ${a.by_act}`);
    }
  }
});

test('an amendment that our copy does not mark is shown with a warning', async () => {
  const { text } = await t.read({ ids: ['23-1927/s8'] });
  assert.match(text, /ALSO AMENDED BY\. Our copy has no mark[\s\S]*No\. 18 of 2024/);
});

test('two laws with the same number stay apart', async () => {
  assert.match((await t.read({ ids: ['6-1990/s1'] })).text, /Western Province Financial Statute/);
  assert.match((await t.read({ ids: ['6-1990-act/s2'] })).text, /Civil Procedure Code/);
});

test('names, IDs and citations find the right Act', async () => {
  for (const [name, id] of [['PFO', '7-1840'], ['7-1840', '7-1840'], ['Prevention of Frauds', '7-1840'], ['the Notaries Ordinance, No. 1 of 1907', '1-1907'], ['CPC', '2-1889'],
    ['Rent Act', '7-1972'], ['Partition Act', '21-1977'], ['Crown Lands Ordinance', '8-1947'], ['Registration of Documents', '23-1927'], ['Stamp Duty Act', '43-1982']] as const)
    assert.deepEqual((await t.findAct(name)).map(a => a.id), [id], name);
  assert.ok((await t.findAct('Matrimonial Rights')).length === 2);
  assert.match((await t.read({ ids: ['Prevention of Frauds Ordinance s.2'] })).text, /\[7-1840\/s2\]/);
  assert.match((await t.read({ ids: ['7-1840/S2(1)'] })).text, /\[7-1840\/s2\]/);
});

test('missing things are never reported as "no such law"', async () => {
  const gone = await t.read({ ids: ['1-1907/s14'] });
  assert.ok(gone.isError); assert.match(gone.text, /not in our copy/); assert.match(gone.text, /No\. 31 of 2022, s\.5 \(repeal\)/);
  const act = await t.read({ ids: ['99-1999/s1'] });
  assert.ok(act.isError); assert.match(act.text, /may still exist/);
  assert.match((await t.browse({ act: 'Notary Act' })).text, /Did you mean Notaries Ordinance \(1-1907\)/);
  assert.match((await one('zzzz qqqq')).text, /does not mean there is no such law/);
  assert.match((await one('rent', 'Recovery of Loans Act')).text, /not an Act in this collection.*Searched all Acts/s);
});

test('search finds well-known sections', async () => {
  const top = async (q: string, act: string | undefined, id: string, n = 5) => {
    const got = [...(await one(q, act)).text.matchAll(/^(\S+\/s\S+) \|/gm)].map(m => m[1]).slice(0, n);
    assert.ok(got.includes(id), `${q}: ${got}`);
  };
  await top('deed immovable property notary witnesses', undefined, '7-1840/s2');
  await top('ten years undisturbed uninterrupted possession', undefined, '22-1871/s3');
  await top('section 12', 'Partition Law', '21-1977/s12', 1);
  await top('prior registration priority instrument', 'RDO', '23-1927/s7');
  await top('revocation deed of gift gross ingratitude', undefined, '5-2017/s2', 7);
});

test('odd input is safe', async () => {
  for (const q of ['"', "'; DROP TABLE acts; --", 'NEAR(a b)', 'act:deed*', '???', 'සිංහල ඔප්පුව', 'a'.repeat(300)]) assert.ok((await one(q)).text, q);
  for (const id of ['', '/s', '7-1840/s', "7-1840/s2' OR 1=1", '%']) assert.ok((await t.read({ ids: [id] })).isError, id);
  assert.equal(rows('SELECT count(*) n FROM acts')[0]!.n, 184);
});

test('no result is longer than 20,000 characters', async () => {
  for (const a of rows('SELECT id FROM acts')) assert.ok((await t.browse({ act: a.id })).text.length <= 20_000, a.id);
  const long = rows('SELECT id FROM sections ORDER BY length(body) DESC LIMIT 10').map(r => r.id);
  const { text } = await t.read({ ids: long });
  assert.ok(text.length <= 21_000); assert.match(text, /Not shown, because the result would be too long\. Read these next/);
});

test('the data files do not hold private or source details', () => {
  for (const c of rows(`SELECT group_concat(name) c FROM pragma_table_info('sections')`)) assert.equal(c.c, 'n,id,act_id,part,number,heading,body,notes');
  assert.equal(rows(`SELECT count(*) n FROM sections WHERE body LIKE '%http%' OR body LIKE '%www.%' OR body LIKE '%@%.%' OR notes LIKE '%http%'`)[0]!.n, 0);
});
