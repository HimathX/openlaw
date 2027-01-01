import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/server.ts';
import { db } from './db.ts';

const url = new URL('https://test.local/mcp');
const connect = async (options = {}) => {
  const client = new Client({ name: 'test', version: '1' }, options);
  await client.connect(new StreamableHTTPClientTransport(url, { fetch: (u, init) => worker.fetch(new Request(u, init), { DB: db }) }));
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

test('paths, private address and rate limit', async () => {
  const get = (path: string, env = {}) => worker.fetch(new Request(`https://test.local${path}`), { DB: db, ...env });
  assert.match(await (await get('/')).text(), /Not legal advice/);
  assert.equal((await get('/other')).status, 404);
  assert.equal((await get('/mcp', { PATH_KEY: 'k' })).status, 404);
  assert.equal((await get('/', { PATH_KEY: 'k' })).status, 404);
  assert.notEqual((await get('/k/mcp', { PATH_KEY: 'k' })).status, 404);
  assert.equal((await get('/mcp', { LIMITER: { limit: async () => ({ success: false }) } })).status, 429);
});
