// The three tools. They need only a D1-style database, so the same code runs on Cloudflare and in the tests.

export interface Db { prepare(sql: string): { bind(...v: unknown[]): { all<T>(): Promise<{ results: T[] }> } } }
type Act = { id: string; kind: 'principal' | 'amending'; title: string; label: string; year: number; names: string; long_title: string; missing: string; n: number; first: number };   // its sections are rows first to first + n - 1
type Section = { n: number; id: string; act_id: string; part: string; number: string; heading: string; body: string; notes: string };
type Amendment = { section_id: string; by_act: string | null; by_section: string; year: number; operation: string; marked: number; wording: string | null; sure: number };
export type Result = { text: string; isError?: boolean };

const MAX = 20_000;        // characters in one result
const PART = 12_000;       // a longer section is read in parts
const WORDING = 1_500;     // amending wording shown for one amendment
const WORDINGS = 5_000;    // amending wording shown for one section
const NOTICE = 'Unofficial copy, not checked by a lawyer. May contain scanning errors.';

const STOP = new Set('a an and any are as at be been but by can could do does for from had has have he her his how i if in into is it its may me must my no not of on or shall she should so some such than that the their them then there these they this to under up was we were what when where which who whom whose why will with would you your'.split(' '));
const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const plain = (s: string) => words(s.replace(/\(\s*amendment\s*\)/gi, ' amendment ')).filter(w => !['the', 'of', 'and', 'act', 'ordinance', 'law', 'statute', 'no'].includes(w));
const baseNumber = (s: string) => s.match(/^\d+[A-Z]{0,2}/i)?.[0] ?? s;
const cut = (s: string, n: number) => s.length <= n ? s : s.slice(0, s.lastIndexOf(' ', n)) + '…';

export function makeTools(db: Db) {
  const all = async <T>(sql: string, ...v: unknown[]) => (await db.prepare(sql).bind(...v).all<T>()).results;
  let cache: Act[] | undefined;                                     // the Acts never change while the server runs
  const acts = async () => cache ??= await all<Act>('SELECT * FROM acts ORDER BY kind DESC, title');

  /** Turns an ID, a title or a common name into Acts. One result is a match, several are a tie, none is unknown. */
  async function findAct(input: string): Promise<Act[]> {
    const list = await acts(), id = input.trim().toLowerCase();
    const exact = list.filter(a => a.id === id);
    if (exact.length) return exact;
    const cited = input.match(/no\.?\s*(\d+)\s+of\s+(\d{4})/i);
    if (cited) { const hit = list.filter(a => a.id.startsWith(`${cited[1]}-${cited[2]}`)); if (hit.length) return hit; }
    const want = plain(input.replace(/no\.?\s*\d+\s+of\s+\d{4}/i, '')), key = want.join(' ');
    if (!key) return [];
    const same = list.filter(a => [a.title, ...a.names.split('|')].some(t => t && plain(t).join(' ') === key));
    if (same.length) { const main = same.filter(a => a.kind === 'principal'); return main.length ? main : same; }
    const holds = (a: Act) => { const have = words(`${a.title} ${a.names}`); return want.every(w => have.some(h => h === w || (w.length > 4 && (h.startsWith(w) || w.startsWith(h) && h.length > 4)))); };
    const principal = list.filter(a => a.kind === 'principal' && holds(a));
    return principal.length ? principal : list.filter(a => a.kind === 'amending' && holds(a));
  }
  async function suggest(input: string) {
    const pairs = (s: string) => { const t = ` ${plain(s).join(' ')} `; return new Set([...t].slice(1).map((c, i) => t[i] + c)); };
    const p = pairs(input), score = (a: Act) => Math.max(...[a.title, ...a.names.split('|')].filter(Boolean).map(t => { const q = pairs(t); return 2 * [...p].filter(x => q.has(x)).length / (p.size + q.size || 1); }));
    const near = (await acts()).filter(a => a.kind === 'principal').map(a => ({ a, s: score(a) })).filter(x => x.s > 0.35).sort((x, y) => y.s - x.s).slice(0, 3);
    return near.length ? ` Did you mean ${near.map(x => `${x.a.title} (${x.a.id})`).join(', ')}?` : ' Use browse_act with no input to list the Acts.';
  }
  const tie = (input: string, hit: Act[]) => `"${input}" fits more than one Act: ${hit.slice(0, 6).map(a => `${a.title} (${a.id})`).join(', ')}. Use an ID.`;
  const unknownAct = async (input: string) => `"${input}" is not an Act in this collection, which covers only some conveyancing statutes. The Act may still exist.${await suggest(input)}`;

  // ---------------------------------------------------------------- search_law
  async function search(input: { searches: { query: string; act?: string }[]; limit?: number }): Promise<Result> {
    const limit = input.limit ?? 20, notes: string[] = [], score = new Map<number, number>(), terms = new Set<string>();
    await acts();
    const lists = await Promise.all(input.searches.map(async ({ query, act }) => {
      let only: Act | undefined;
      if (act) {
        const hit = await findAct(act);
        if (hit.length === 1) only = hit[0]; else notes.push((hit.length ? tie(act, hit) : await unknownAct(act)) + ' Searched all Acts.');
      }
      const t = [...new Set(words(query))].filter(w => !STOP.has(w) && (w.length > 1 || /\d/.test(w))).slice(0, 24);
      t.forEach(w => terms.add(w));
      if (!t.length) { notes.push(`"${query}" has no words to search for.`); return []; }
      if (only?.kind === 'amending') return (await all<{ n: number }>('SELECT n FROM sections WHERE act_id = ? ORDER BY n LIMIT 50', only.id)).map(r => r.n);
      const found = (await all<{ n: number }>(
        `SELECT rowid AS n FROM search WHERE search MATCH ? ${only ? 'AND rowid BETWEEN ? AND ?' : ''} ORDER BY bm25(search, 3, 1, 4, 1) LIMIT 50`,   // a row range reads far fewer rows than a join
        t.map(w => `"${w}"`).join(' OR '), ...(only ? [only.first, only.first + only.n - 1] : []))).map(r => r.n);
      const asked = only && query.match(/\b(?:section|sec|s)\.?\s*(\d+[A-Z]{0,2})\b/i)?.[1];          // "section 12" goes first
      const direct = asked ? (await all<{ n: number }>('SELECT n FROM sections WHERE id = ?', `${only!.id}/s${asked}`)).map(r => r.n) : [];
      return [...direct, ...found.filter(n => !direct.includes(n))];
    }));
    for (const list of lists) list.forEach((n, i) => score.set(n, (score.get(n) ?? 0) + 1 / (10 + i)));   // rank fusion
    const top = [...score].sort((a, b) => b[1] - a[1]).slice(0, limit).map(x => x[0]);
    const note = notes.length ? [...new Set(notes)].join('\n') + '\n\n' : '';
    if (!top.length) return { text: `${note}No section matched. This does not mean there is no such law. Try other words, or browse_act.` };
    const rows = await all<Section & { title: string; amended: number }>(
      `SELECT s.*, a.title, (SELECT count(*) FROM amendments m WHERE m.section_id = s.id) AS amended FROM sections s JOIN acts a ON a.id = s.act_id WHERE s.n IN (${top.map(() => '?').join(',')})`, ...top);
    const by = new Map(rows.map(r => [r.n, r]));
    const lines = top.map(n => by.get(n)!).map(r => `${r.id} | ${cut(r.heading, 90) || 'no heading'}${r.amended ? ' | amended' : ''}\n  ${snippet(r.body, terms)}`);
    const names = [...new Map(rows.map(r => [r.act_id, r.title]))].map(([id, title]) => `${id} = ${title}`).join('; ');
    return { text: `${note}${names}\n\n${lines.join('\n')}\n\nRead the exact text with read_sections before you rely on it.` };
  }
  function snippet(body: string, terms: Set<string>) {
    const stems = [...terms].map(t => t.slice(0, Math.max(4, t.length - 3))), low = body.toLowerCase(), size = 100;
    if (body.length <= size) return body;
    let best = 0, most = -1;
    for (let i = 0; i < low.length; i += 60) { const w = low.slice(i, i + size), k = stems.filter(t => w.includes(t)).length; if (k > most) { most = k; best = i; } }
    const from = best ? body.indexOf(' ', best) + 1 : 0;
    return (from ? '…' : '') + cut(body.slice(from), size);
  }

  // ---------------------------------------------------------------- read_sections
  async function read(input: { ids: string[]; part?: number }): Promise<Result> {
    const list = await acts(), label = (id: string | null, year: number) => list.find(a => a.id === id)?.label ?? (id ? `No. ${id.replace('-', ' of ')}` : `An amending Act of ${year}, number not recorded`);
    const out: string[] = [], later: string[] = []; let size = 0, found = 0, lastAct = '';
    for (const raw of [...new Set(input.ids.map(s => s.trim()))]) {
      let id = raw;
      if (!/^\d+-\d{4}(-act)?\/s/i.test(raw)) {                                       // "Prevention of Frauds Ordinance s.2"
        const m = raw.match(/^(.*?)[\s,\/]+(?:section|sec\.?|s\.?)\s*(\S+)$/i), hit = m ? await findAct(m[1]!) : [];
        if (hit.length !== 1) { out.push(`${raw}: ${!m ? 'not a section ID. IDs look like 7-1840/s2.' : hit.length ? tie(m[1]!, hit) : await unknownAct(m[1]!)}`); continue; }
        id = `${hit[0]!.id}/s${m![2]}`;
      }
      id = id.replace(/\/s(\w+)(\(.*)?$/i, '/s$1');                                         // 7-1840/s2(1) -> 7-1840/s2
      const [s] = await all<Section>('SELECT * FROM sections WHERE id = ?', id);
      const act = list.find(a => a.id === (s?.act_id ?? id.split('/')[0]!.toLowerCase()));
      if (!act) { out.push(`${raw}: ${await unknownAct(id.split('/')[0]!)}`); continue; }
      const changes = await all<Amendment>('SELECT * FROM amendments WHERE section_id = ? ORDER BY year, rowid', id);
      const amended = act.kind === 'principal' ? await amendments(changes, id, label, !!s) : '';
      let text: string;
      if (!s) text = `${id}: not in our copy of the ${act.label}. This does not mean the law has no such section. It may have been repealed, or lost in extraction.${amended}`;
      else {
        const parts = split(s.body), k = input.ids.length === 1 ? Math.min(input.part ?? 1, parts.length) : 1;
        text = (act.id === lastAct ? '' : `${act.label}\n`) + `\n[${s.id}] s.${s.number.replace(/^x/, '')}  ${s.heading}\n${parts[k - 1]}` +
          (parts.length > 1 ? `\n[Part ${k} of ${parts.length}.${k < parts.length ? ` For the next part: read_sections with ids ["${s.id}"] and part ${k + 1}.` : ''}]` : '') +
          (s.notes ? `\nNote: ${s.notes}` : '') + (k === 1 ? amended : '');
      }
      if (out.length && size + text.length > MAX) { later.push(s?.id ?? id); continue; }
      if (s) { found++; lastAct = act.id; }
      out.push(text); size += text.length;
    }
    if (later.length) out.push(`\nNot shown, because the result would be too long. Read these next: ${later.join(', ')}`);
    return { text: (found ? NOTICE + '\n\n' : '') + out.join('\n'), isError: !found && !later.length };
  }
  function split(body: string) {
    const parts: string[] = [];
    while (body.length > PART) { let i = body.lastIndexOf('. ', PART); if (i < PART / 2) i = body.lastIndexOf(' ', PART); parts.push(body.slice(0, i + 1)); body = body.slice(i + 1).trimStart(); }
    return [...parts, body];
  }
  async function amendments(changes: Amendment[], id: string, label: (id: string | null, year: number) => string, held: boolean) {
    if (!changes.length) return '';
    const groups = new Map<string, Amendment[]>();                                    // one entry for each amending section
    for (const c of changes) { const k = `${c.marked}|${c.by_act ?? c.year}|${baseNumber(c.by_section)}`; groups.set(k, [...groups.get(k) ?? [], c]); }
    const need = [...new Set(changes.filter(c => c.wording && c.sure).map(c => c.wording!))].slice(0, 90);
    const texts = new Map<string, string>(need.length ? (await all<Section>(`SELECT * FROM sections WHERE id IN (${need.map(() => '?').join(',')})`, ...need)).map(s => [s.id.toLowerCase(), s.body] as const) : []);
    const number = id.split('/s')[1]!.replace(/^x/, '');
    let left = WORDINGS; const shown: [string[], string[]] = [[], []];
    for (const g of groups.values()) {
      const c = g[0]!, base = baseNumber(c.by_section), subs = g.map(x => x.by_section.slice(base.length)).filter(Boolean);
      const how = [...new Set(g.map(x => x.operation).filter(o => o && o !== 'unknown'))].join(', ');
      let line = `- ${label(c.by_act, c.year)}${base ? `, s.${base}${subs.join(', ')}` : ''}${how ? ` (${how})` : ''}`;
      const body = c.wording && texts.get(c.wording.toLowerCase());
      if (body) {
        const at = body.length > WORDING ? Math.max(0, body.search(new RegExp(`(?<![\\dA-Za-z])${number}(?![\\dA-Z])`, 'i')) - 150) : 0;
        const part = cut(body.slice(at ? body.indexOf(' ', at) + 1 : 0), Math.min(WORDING, left));
        if (left < 200) line += `\n  Wording: read ${c.wording}`;
        else { left -= part.length; line += `\n  "${at ? '…' : ''}${part}"${part.length < body.length ? ` [full wording: ${c.wording}]` : ''}`; }
      } else line += c.wording ? `\n  Wording not confirmed. It may be ${c.wording}.` : '. Wording not held.';
      shown[c.marked ? 0 : 1].push(line);
    }
    if (!held) return `\n\nAmending Acts that name this section:\n${[...shown[0], ...shown[1]].join('\n')}`;
    return (shown[0].length ? `\n\nAMENDED BY\n${shown[0].join('\n')}` : '') +
      (shown[1].length ? `\n\nALSO AMENDED BY. Our copy has no mark for these, so its text may be out of date:\n${shown[1].join('\n')}` : '');
  }

  // ---------------------------------------------------------------- browse_act
  async function browse(input: { act?: string; part?: string }): Promise<Result> {
    if (!input.act) {
      const list = (await acts()).filter(a => a.kind === 'principal');
      return { text: `${list.length} conveyancing statutes. No case law, and not every statute.\n\n${list.map(a => `${a.id} | ${a.title} | ${a.n} sections`).join('\n')}` };
    }
    const hit = await findAct(input.act);
    if (hit.length !== 1) return { text: hit.length ? tie(input.act, hit) : await unknownAct(input.act), isError: true };
    const act = hit[0]!, rows = await all<Section>('SELECT n, id, part, number, heading FROM sections WHERE act_id = ? ORDER BY n', act.id);
    const parts: { name: string; rows: Section[] }[] = [];
    for (const r of rows) { const last = parts.at(-1); if (last?.name === r.part) last.rows.push(r); else parts.push({ name: r.part, rows: [r] }); }
    const line = (r: Section) => `${r.id} | ${cut(r.heading, 110) || 'no heading'}`;
    const head = `${act.label}${act.kind === 'amending' ? ' (amending Act)' : ''}\n${cut(act.long_title, 300)}`.trim();
    if (input.part) {
      const p = input.part.trim(), k = /^\d+$/.test(p) ? parts[+p - 1] : undefined, want = words(p);
      const pick = k ? [k] : parts.filter(x => want.every(w => words(x.name).includes(w)));
      if (!pick.length) return { text: `The ${act.title} has no Part "${p}". Call browse_act without part to list its Parts.`, isError: true };
      return { text: fit(`${act.label}\n`, pick.flatMap(x => [`\n${x.name || 'Opening sections'}`, ...x.rows.map(line)])) };
    }
    const by = await all<{ by_act: string }>('SELECT DISTINCT by_act FROM amendments WHERE section_id >= ? AND section_id < ? AND by_act IS NOT NULL ORDER BY year', `${act.id}/`, `${act.id}0`);
    const tail = (by.length ? `\n\nAmended by: ${by.map(b => b.by_act.replace('-act', '').replace('-', ' of ')).join(', ')}` : '') +
      (act.missing ? `\n\nNot in our copy (repealed, or lost in extraction): ${cut(act.missing, 900)}` : '');
    const full = parts.flatMap(x => [...(parts.length > 1 ? [`\n${x.name || 'Opening sections'}`] : []), ...x.rows.map(line)]);
    if (parts.length > 1 && full.join('\n').length > 7_000)
      return { text: fit(head + '\n\nParts. To list the sections of one, call browse_act again with its number as part.\n', parts.map((x, i) => `${i + 1} | ${x.name || 'Opening sections'} | ${x.rows.length > 1 ? `s.${x.rows[0]!.number} to s.${x.rows.at(-1)!.number}` : `s.${x.rows[0]!.number}`}`), tail) };
    return { text: fit(head + '\n', full, tail) };
  }
  function fit(head: string, lines: string[], tail = '') {
    let size = head.length + tail.length, i = 0;
    while (i < lines.length && size + lines[i]!.length + 1 < MAX - 100) size += lines[i++]!.length + 1;
    return head + '\n' + lines.slice(0, i).join('\n') + (i < lines.length ? `\n[${lines.length - i} more lines not shown. Use part, or search_law with this Act.]` : '') + tail;
  }
  return { search, read, browse, findAct };
}
