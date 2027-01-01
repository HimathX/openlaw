# openlaw

Sri Lankan conveyancing statutes for AI assistants, served over [MCP](https://modelcontextprotocol.io).

Claude, ChatGPT, Gemini and other MCP apps can search 57 statutes, read exact sections, and see the Acts that amended each one.

- **Not legal advice.** This is an unofficial copy. It may contain scanning errors, and no lawyer has checked it.
- **Statutes only.** There is no case law, and not every statute is here.
- **Private.** Searches are not stored. Still, do not type client names.

## Tools

| Tool | What it does |
|---|---|
| `search_law` | Finds sections by key words. Takes up to four searches at once |
| `read_sections` | Gives the exact text of sections, each with its amendments |
| `browse_act` | Lists the statutes, or the contents of one |

All three only read.

## Run it on your computer

You need Node.js 24 or later. No account is needed.

```sh
npm install
npm run db      # builds the database from data/law
npm run dev     # starts the server at http://localhost:8787/mcp
```

To add it to Claude Code:

```sh
claude mcp add --transport http openlaw http://localhost:8787/mcp
```

## How it works

`data/law/*.jsonl` is the law text. `build/make-db.ts` checks it and turns it into one SQLite database. `src/tools.ts` has the three tools, and `src/server.ts` serves them on Cloudflare Workers with a D1 database. `site/` is the landing page. Search is SQLite's own keyword search. There is no AI model and no vector database.

`npm test` checks that every section comes back exactly as stored, among other things.

## Corrections

Please open an issue with the section ID, such as `7-1840/s2`, and what is wrong.

## Licence

The code is under Apache 2.0. We claim no rights over the text of the law.
