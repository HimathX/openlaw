import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/server.ts';
import { readFileSync } from 'node:fs';
import { db, sqlite } from './db.ts';

const ASSETS = { fetch: async () => new Response('the page') };
const url = new URL('https://test.local/mcp');
const connect = async (options = {}) => {
  const client = new Client({ name: 'test', version: '1' }, options);
  await client.connect(new StreamableHTTPClientTransport(url, { fetch: (u, init) => worker.fetch(new Request(u, init), { DB: db, ASSETS }) }));
  return client;
};

for (const [name, options] of [['older clients', {}], ['2026-07-28 clients', { versionNegotiation: { mode: 'auto' } }]] as const)
  test(`${name}: list and call the tools`, async () => {
    const client = await connect(options);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), ['browse_act', 'read_sections', 'search_law']);
    for (const t of tools) { assert.ok(t.title); assert.equal(t.annotations?.readOnlyHint, true); }
    assert.ok(JSON.stringify(tools).length < 4_000, `tool descriptions are ${JSON.stringify(tools).length} characters`);
    const r = await client.callTool({ name: 'read_sections', arguments: { ids: ['7-1840/s2'] } });
    assert.match((r.content as { text: string }[])[0]!.text, /\[7-1840\/s2\][\s\S]*AMENDED BY/);
    const bad = await client.callTool({ name: 'read_sections', arguments: { ids: [] } });
    assert.equal(bad.isError, true);
    await client.close();
  });

test('paths, private codes and rate limit', async () => {
  const get = (path: string, env = {}) => worker.fetch(new Request(`https://test.local${path}`), { DB: db, ASSETS, ...env });
  assert.equal(await (await get('/')).text(), 'the page');
  assert.notEqual(await (await get('/mcp')).text(), 'the page');
  const PATH_KEY = 'short-1,long-2', page = async (path: string) => { const r = await get(path, { PATH_KEY }); return r.status === 200 ? r.text() : r.status; };
  for (const path of ['/', '/mcp', '/wrong/', '/wrong/mcp', '/short-12/mcp', '/short-1,long-2/mcp']) assert.equal(await page(path), 404, path);
  for (const code of ['short-1', 'long-2']) {
    assert.equal(await page(`/${code}/`), 'the page'); assert.equal(await page(`/${code}`), 302);
    assert.ok(![404, 'the page'].includes(await page(`/${code}/mcp`)));
  }
  assert.equal((await get('/mcp', { LIMITER: { limit: async () => ({ success: false }) } })).status, 429);
});

test('the page shows the same law as the database', () => {
  const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>');
  const samples = [...html.matchAll(/data-section="([^"]+)"/g)].map(m => m[1]!);
  assert.equal(samples.length, 5);
  for (const id of samples) assert.ok(html.includes((sqlite.prepare('SELECT body FROM sections WHERE id = ?').get(id) as { body: string }).body), id);
  const acts = sqlite.prepare("SELECT title, year FROM acts WHERE kind = 'principal'").all() as { title: string; year: number }[];
  for (const a of acts) assert.ok(html.includes(`<li>${a.title} <span>${a.year}</span></li>`), a.title);
  assert.equal(html.match(/<li>[^<]+ <span>\d{4}<\/span><\/li>/g)!.length, acts.length);
  assert.ok(html.includes(`look up ${acts.length} statutes`));
});
