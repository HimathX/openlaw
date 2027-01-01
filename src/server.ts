// Cloudflare Worker: the MCP endpoint and one plain page.
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { makeTools, type Db, type Result } from './tools.ts';

interface Env {
  DB: Db;
  LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  PATH_KEY?: string;      // while testing: the server answers only at /<PATH_KEY>/mcp
}

const INSTRUCTIONS = `Sri Lankan conveyancing statutes with their amendments. Statutes only: no case law, and not every statute.
Search, then read the sections, then answer. Cite the Act and section. Quote only text returned by read_sections.
Check each section's amendments. If something is not here, say it is not in this collection, never that no such law exists.
This is an unofficial copy and not legal advice.`;
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const reply = async (r: Promise<Result>) => { const { text, isError } = await r; return { content: [{ type: 'text' as const, text }], ...(isError ? { isError } : {}) }; };

export function mcpServer(db: Db) {
  const tools = makeTools(db);
  const server = new McpServer({ name: 'openlaw', title: 'openlaw: Sri Lankan conveyancing law', version: '0.1.0' },
    { instructions: INSTRUCTIONS, cacheHints: { 'tools/list': { ttlMs: 3_600_000, cacheScope: 'public' } } });
  server.registerTool('search_law', {
    title: 'Search Sri Lankan conveyancing statutes',
    description: 'Find sections by words. This is keyword search, so use the words a statute would use, not a full question. Send 2 to 4 short searches with different wording in one call, and name the Act when you know it. Returns section IDs and short extracts.',
    inputSchema: z.object({
      searches: z.array(z.object({
        query: z.string().min(1).max(300).describe('3 to 8 key words, e.g. "deed two witnesses notary signed"'),
        act: z.string().max(200).optional().describe('Search only this Act. ID, title or common name'),
      })).min(1).max(4),
      limit: z.number().int().min(1).max(30).optional().describe('Sections to return. Default 20'),
    }), annotations: readOnly,
  }, a => reply(tools.search(a)));
  server.registerTool('read_sections', {
    title: 'Read sections with their amendments',
    description: 'Get the exact text of sections, each with the Acts that amended it. Also reads sections of an amending Act, e.g. "31-2022/s10".',
    inputSchema: z.object({
      ids: z.array(z.string().min(1).max(200)).min(1).max(10).describe('Section IDs, e.g. ["7-1840/s2", "1-1907/s20"]'),
      part: z.number().int().min(1).optional().describe('Part of one very long section. Use with a single ID'),
    }), annotations: readOnly,
  }, a => reply(tools.read(a)));
  server.registerTool('browse_act', {
    title: 'Browse the Acts and their contents',
    description: 'With no input, lists the statutes held. With an Act, lists its sections, or its Parts if it is long.',
    inputSchema: z.object({
      act: z.string().max(200).optional().describe('ID, title or common name, e.g. "7-1840"'),
      part: z.string().max(200).optional().describe('Number or name of one Part of that Act'),
    }), annotations: readOnly,
  }, a => reply(tools.browse(a)));
  return server;
}

const PAGE = `openlaw: Sri Lankan conveyancing statutes for AI assistants (MCP server)

Add this site's address followed by /mcp as a custom connector in Claude, ChatGPT or another MCP app. No login.

Conveyancing statutes only. No case law. Not legal advice.
This is an unofficial copy. It may contain errors and has not been checked by a lawyer.
Searches are not stored. Do not type client names.
`;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/' && !env.PATH_KEY) return new Response(PAGE, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    if (pathname !== (env.PATH_KEY ? `/${env.PATH_KEY}/mcp` : '/mcp')) return new Response('Not found', { status: 404 });
    // Many people can share one address through Claude or ChatGPT, so the limit is generous (see wrangler.jsonc).
    if (env.LIMITER && !(await env.LIMITER.limit({ key: request.headers.get('cf-connecting-ip') ?? 'unknown' })).success)
      return new Response('Too many requests. Try again in a minute.', { status: 429, headers: { 'retry-after': '60' } });
    return createMcpHandler(() => mcpServer(env.DB), { maxRequestBodySize: 64_000 }).fetch(request);
  },
};
