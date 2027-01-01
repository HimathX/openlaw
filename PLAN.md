# openlaw: plan for a Sri Lankan conveyancing law MCP server

Draft 4, 1 January 2027. The database and the three tools are built and online at a private address for testing.

Labels: **[measured]** I ran it. **[read]** from a source in section 11. **[judgement]** my opinion.

---

## 1. Summary

An MCP server that lets Claude, ChatGPT and Gemini find and read Sri Lankan conveyancing statutes, with each section's amendments shown next to it.

- **Three read-only tools:** search, read sections, browse an Act.
- **One SQLite file**, about 10 MB, with SQLite's built-in keyword search.
- **Hosted on Cloudflare's free plan**, at your domain. Expected cost: $0 a month.
- **No vector database** to start. If tests show we need one, Cloudflare's is free at our size.

### Decisions

| Topic | Decision |
|---|---|
| Scope | Statutes only, conveyancing only. No judgments |
| Release | Public, without promotion |
| Name | openlaw |
| Four laws without sections | Parse them. **Done** |
| 22 statutes with headings only | Dropped |
| Amendment markers with no stated type of change | Accepted. 143 were filled in from the amending Acts |
| Reading a section | Always show its amendments |
| Where the text came from | Not named in results, data files or this plan |
| Free indexing services | Use one only if it beats plain search |

---

## 2. What version 1 contains

| Part | Statutes | Sections |
|---|---|---|
| Already split into sections | 52 | 4,138 |
| Newly parsed (section 3) | 4 | 503, plus 16 court forms |
| Rent Act, already split but missing from the main file | 1 | 49 |
| **Total** | **57** | **4,690** |

[measured]

**Known gaps:**

- No lawyer has checked the text. Results say so.
- Some section numbers are missing. The largest gaps are the Civil Procedure Code (107 of 840) and the Land Development Ordinance (45 of 172). Some were repealed and some were lost in extraction.
- 127 amending Acts are also held, as 1,390 sections that can be read by ID.
- We have the dates of older versions of sections, but not their wording.

---

## 3. The four parsed laws

Results: `data/parsed/sections.jsonl` and `data/parsed/acts.jsonl`. Script: `build/parse_four_laws.py`.

| Law | Sections | Sections with amendments | Missing from the source PDF |
|---|---|---|---|
| Partition Law No. 21 of 1977 | 88, plus 16 court forms | 38 | Ends of some lines in the forms |
| Evidence Ordinance No. 14 of 1895 | 179 | 35 | Section 163 |
| Pradeshiya Sabhas Act No. 15 of 1987 | 229 | 9 | All schedules |
| Partnership Ordinance No. 21 of 1866 | 7 | 0 | Nothing seen |

[measured]

**How I checked it**

- In the three longer laws, every character in the sections part of the PDF was placed somewhere.
- Section numbers run in order with no other gaps. Every section has a heading and text.
- I compared the result with an older parse in the repository. Partition matched on all 88 sections. Pradeshiya Sabhas matched on 225 of 229, and in the other four the old parse was wrong.
- Evidence differed more. In the sections I read, the old parse had put text under the wrong number. I did not read every one.

**Fixed by hand:** Evidence sections 3, 4, 107 and 108, and one scanning error in Partnership section 3. Each is noted on its record.

---

## 4. Designs worth copying

I looked at popular MCP servers that serve other kinds of data.

| Server | How it works | What we copy |
|---|---|---|
| [Microsoft Learn](https://github.com/MicrosoftDocs/mcp) | Search tool and read tool. Free, no login. Can cap the tokens returned | Separate search from reading. A size limit |
| [Context7](https://github.com/upstash/context7) (67,000 stars) | First turns a name into an exact ID, then searches inside it | Accept any common name for an Act and turn it into an ID |
| [qmd](https://github.com/tobi/qmd) (32,000 stars, MIT) | SQLite keyword search, plus optional AI models. Takes several queries at once and merges them. Reads many items in one call | **The closest match.** SQLite, grouped searches, grouped reads |
| [PageIndex](https://github.com/VectifyAI/PageIndex) (41,000 stars, MIT) | No vectors. The LLM walks a table of contents to the right page | Browse an Act by Part and section |
| [docs-mcp-server](https://github.com/arabold/docs-mcp-server) (2,000 stars, MIT) | Ready-made. SQLite keyword search, vectors optional | Proof that vectors can stay optional |

[read]

**Can we use one as it is? I don't think so.** They are built for general documents. I found none that reads an exact section by number and shows its amendments. PageIndex also uses an LLM to build its contents list, and our statutes already have one.

So we copy the design and write a small server. If we reuse any MIT code, we credit it.

---

## 5. Free indexing services

| Service | Free allowance | Fits our size? | Verdict |
|---|---|---|---|
| **Cloudflare D1 with SQLite search** | 500 MB per database, 5 million rows read a day | Yes, easily | **Use this** |
| Cloudflare Vectorize (vectors) | 5 million stored and 30 million searched dimensions a month | Yes: about 34,000 searches a month | **Backup, only if tests show a need** |
| Cloudflare AI Search (ready-made, has its own MCP address) | 1,000 keyword and 1,000 semantic searches a month, then $0.10 and $0.75 per 1,000 | Small allowance | No. Search only, no exact reading |
| Pinecone Starter | 2 GB, 1 million read units a month, US region only | Yes | No. Another account, and Vectorize does the same job beside our server |
| Algolia | 10,000 searches a month | Borderline | No |

Cloudflare allowances come from its own documentation. Pinecone, Algolia and the AI Search tool details come from third-party pages. The Vectorize estimate assumes about 5,000 sections and 768 numbers per vector.

### Why not start with vectors?

Share of needed sections found in the top 20, on the same 40 exam questions:

| Method | Found |
|---|---|
| Whole question, keyword search | 48% |
| Whole question, best embedding set-up from earlier work | 69% |
| LLM writes short queries and names the Act, keyword search | 84% |

Embeddings help when the query is badly written. An LLM writes good queries, so the gain should shrink. [judgement]

This was a small test. I wrote the queries myself, no lawyer has approved the answer labels, and 11 questions shared the same queries. Counting each set of queries once gives 79% instead of 84%.

---

## 6. Design

```
our statute files  ->  text and amendments only
                            |
                   build/   Python: check, clean, make openlaw.sql
                            |
                   Cloudflare D1 (database)
                            |
                   Cloudflare Worker, 3 tools
                            |
             https://mcp.<your-domain>/mcp
                            |
              Claude      ChatGPT      Gemini
```

| Table | Holds |
|---|---|
| `acts` | ID, title, common names, year, list of amending Acts, known missing sections |
| `sections` | ID such as `7-1840/s2`, Act, Part, number, heading, text |
| `amendments` | Section, amending Act and section, year, type of change, wording if we have it |
| `sections_fts` | Keyword index. A match in a heading or Act title counts for more |

Start a **new repository** with no older history in it.

---

## 7. The three tools

| Tool | What it does | Inputs |
|---|---|---|
| `search_law` | Finds sections by words | `searches`: 1 to 4 of {`query`, optional `act`}; `limit` (default 20) |
| `read_sections` | Gives exact text **and amendments** | `ids`: up to 10; `part` for very long sections |
| `browse_act` | Lists the Acts, or one Act's Parts and sections | optional `act`, optional `part` |

`act` accepts an ID, a title or a common name. If a name fits two Acts, the server lists both and does not guess.

### Example

`read_sections({"ids": ["1-1907/s20"]})`

```
Notaries Ordinance No. 1 of 1907
Not checked by a lawyer.

s.20  Cancellation of notary's warrant.
If any notary shall be lawfully convicted of any offence under this
Ordinance, which, renders him unfit to be entrusted with any responsible
office, ... the warrant granted to him shall be cancelled.

AMENDED BY
- Notaries (Amendment) Act No. 31 of 2022, s.10 (substitution)
  "Section 20 of the principal enactment is hereby amended by the
   substitution for the words 'which, in the opinion of the Minister',
   of the words 'under this Ordinance, which'."
```

The text comes from our data. The section is shortened here, and scanning errors in the amendment are tidied.

### Showing amendments

- 1,110 sections have at least one amendment, 1,533 amendments in all. [measured]
- Our text marks 1,393 of them. For 872 (63%) we show wording that names the section. For 69 we point to wording that may be the right one. For 452 we show the Act and section and say the wording is not held. [measured]
- **140 amendments are not marked in our text at all.** We found them in the amending Acts. Results list them with a warning that the text may be out of date. Nine are from 2011 or later, all to the Registration of Documents Ordinance. Check those first. [measured]
- When an amendment deals with a section we do not hold, the result names that amendment.
- Long amending wording is cut at 1,500 characters. The result says so and gives the ID of the full text.
- Some amending wording comes from poor scans and needs cleaning.
- 66 amending Acts are not held. An official English PDF exists for 20 of them, including the 2024 Partition Law amendment. Add those.

### Rules for every result

- "Not in our copy" must never read as "no such law". Use separate messages for a missing section, a missing Act and no match.
- Never cut a section silently. Long sections come in numbered parts.
- Errors must help: "Did you mean Notaries Ordinance (1-1907)?"
- Plain text results, at most 20,000 characters.
- Mark every tool read-only and give it a title. Claude's directory requires both, and ChatGPT treats unmarked tools as able to make changes. [read]

---

## 8. Hosting, tokens and speed

**Your domain.** Use a subdomain such as `mcp.<your-domain>`. The domain needs to be managed in Cloudflare, which its free plan allows.

**Open to everyone.** No login and no account. To protect the free plan, limit very heavy use. Many Claude or ChatGPT users can arrive through the same few internet addresses, so set that limit generously.

**While testing,** put a long random code in the address. Remove it at launch.

| Item | Figure |
|---|---|
| Database | about 10 MB. The free limit is 500 MB [measured, read] |
| Search time | under 3 milliseconds on my computer. 0.4 to 0.6 seconds online, including the network [measured] |
| Three tool descriptions | about 600 tokens |
| One search with 20 results | about 900 tokens |
| Reading 4 sections with amendments | about 2,000 tokens in one sample |
| **Typical question** | **about 3,500 tokens** |
| Free database limit | 5 million rows read a day. A search of all Acts for common words reads about 3,900 rows, so roughly 1,200 of those a day. A search inside one Act reads far fewer [measured locally] |
| Monthly cost | $0 expected, plus the domain. Cloudflare's paid plan removes the daily limit if use grows |

Token figures assume four characters to a token. [measured, then converted]

**Connecting**

| App | How |
|---|---|
| Claude | Customize > Connectors > Add custom connector |
| Claude Code | `claude mcp add --transport http openlaw <address>` |
| ChatGPT | Plugins > + > Add custom MCP server > No authentication. Reports conflict on Plus and Pro, and I found no route for Free |
| Gemini app | Reported as US only, so probably not in Sri Lanka yet |
| Gemini CLI | `gemini mcp add --transport http openlaw <address>` |

**Updates.** Once a month, check the official list of new Acts. If one amends a statute we hold, a person updates the text. Nothing changes the law text automatically. Each release is a fresh database, and the old one is kept for rollback.

**Privacy.** Do not store search text. Tell users not to type client names.

---

## 9. Testing

| Test | Pass mark | Result |
|---|---|---|
| Data: unique IDs, no empty text, every amendment points to a real Act | All, on every build | Pass |
| Returned text equals stored text | 100% | Pass, all 6,096 |
| Bad input, unknown Acts, very long sections | Clear message every time | Pass |
| Works with older MCP apps and the July 2026 version | Both | Pass |
| Search: 40 exam questions, short queries that name the Act | 75% of needed sections in the top 20 | 86% |
| Questions about laws we do not hold (15) | The model says so in at least 13 | Not run |
| Real use: about 40 questions in each app, with and without openlaw | Clearly more correct citations than the app's own web search | Not run |

The search result is a small test. The queries were written by the same AI that built the search, and no lawyer has approved the answer labels. Without the Act's name, search finds 68%. With only 8 results it finds 62%, so the default is 20.

If the search test fails, add better common names first, then try Vectorize. Paid model runs need your approval first.

---

## 10. Steps

| Step | Work | State |
|---|---|---|
| 1 | Parse the four laws | **Done** |
| 2 | Join all 57 statutes, add and clean the amending wording, build the database | **Done** |
| 3 | Write the three tools and run them on this computer | **Done** |
| 4 | Test (section 9) | Code tests **done**. Tests with real AI apps next |
| 5 | Put it on Cloudflare at your domain, with a private address | **Done** |
| 6 | Landing page (`site/index.html`) | **Done** |
| 7 | A few people try it. Fix what goes wrong | Now |
| 8 | Quiet public release | Needs final approval |

### Quiet public release

- Publish the GitHub repository and one plain page with the address and set-up steps.
- No announcements, and no listing in the Claude or ChatGPT directories for now. People can still add it by address.
- The page must say: conveyancing law only, not legal advice, an unofficial copy that may contain errors, not checked by a lawyer, and no search text is stored.
- Give a contact address for corrections.
- Code licence: Apache 2.0, already in the repository. Claim no rights over the law itself.

---

## 11. Sources

- Servers: [Microsoft Learn](https://github.com/MicrosoftDocs/mcp), [Context7](https://github.com/upstash/context7), [qmd](https://github.com/tobi/qmd), [PageIndex](https://github.com/VectifyAI/PageIndex), [docs-mcp-server](https://github.com/arabold/docs-mcp-server)
- Cloudflare: [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [Vectorize pricing](https://developers.cloudflare.com/vectorize/platform/pricing/), [AI Search limits and pricing](https://developers.cloudflare.com/ai-search/platform/limits-pricing/), [remote MCP guide](https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/)
- Third-party: [Pinecone](https://www.developersdigest.tech/vector-databases/pinecone), [Algolia](https://layerbase.com/blog/algolia-alternatives), [AI Search MCP address](https://md2rich.com/blog/cloudflare-ai-search-vs-algolia-markdown-2026-en), [ChatGPT plans](https://themeisle.com/blog/chatgpt-wordpress-mcp-requirements/), [Gemini app](https://tactiq.io/learn/google-gemini-mcp-support)
- [Claude connector guide](https://claude.com/docs/connectors/building), [OpenAI plugin documentation](https://developers.openai.com/plugins/quickstart.md)
- Official Acts list, collected by [nuuuwan](https://github.com/nuuuwan/lk_legal_docs) (MIT)
