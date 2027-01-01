"""Parse four statutes that so far existed only as unstructured text.

    uv run --no-project --with pdfplumber python build/parse_four_laws.py <folder with the PDFs> data/parsed

The PDFs print margin notes in a narrow left column, section numbers in a second
column and the law in a wide right column. We split by position on the page, so a
margin note never ends up inside the wording. Nothing is rewritten; the few hand
fixes are listed in `notes` on the record they touch.
"""
import collections, hashlib, json, re, sys
from pathlib import Path
import pdfplumber

LAWS = [
    dict(id="21-1977", title="Partition Law", kind="Law", year=1977, number=21,
         pdf="21-1977-partition-law.pdf", body_x=176, schedule=(51, 150)),
    dict(id="14-1895", title="Evidence Ordinance", kind="Ordinance", year=1895, number=14,
         pdf="evidence-ordinance-consolidated-2024.pdf", body_x=230, schedule=None),
    dict(id="15-1987", title="Pradeshiya Sabhas Act", kind="Act", year=1987, number=15,
         pdf="15-1987-pradeshiya-sabha-act.pdf", body_x=176, schedule=None),
]
NUM = re.compile(r"^(\d+[A-Z]{0,2})\.(.*)$")
MARK = re.compile(r"\[\s*(?:S\.?\s*)?([0-9A-Z() ]+?)\s*,\s*(\d+)\s+of\s+(\d{4})\s*\]")
LINE_GAP = 17.8          # lines of one paragraph sit about 16 pt apart


def lines_of(words):
    """Group words into printed lines: [(top, x0, text, bold)]."""
    rows = []
    for w in sorted(words, key=lambda w: (w["top"], w["x0"])):
        if rows and abs(w["top"] - rows[-1][0]) <= 3.5:
            rows[-1][1].append(w)
        else:
            rows.append([w["top"], [w]])
    out = []
    for top, ws in rows:
        ws.sort(key=lambda w: w["x0"])
        out.append((top, ws[0]["x0"], " ".join(w["text"] for w in ws), all("Bold" in w["fontname"] for w in ws)))
    return out


def is_heading(x0, text, bold):
    letters = [c for c in text if c.isalpha()]
    return x0 > 180 and len(letters) > 3 and sum(c.isupper() for c in letters) / len(letters) > 0.9 and (bold or x0 > 195)


def follows(prev, new):
    """Is `new` the next section number after `prev`? (24 -> 24A -> 25)"""
    a, b = (re.match(r"(\d+)([A-Z]*)", x).groups() for x in (prev or "0", new))
    return (int(b[0]) == int(a[0]) + 1 and b[1] in ("", "A")) or (b[0] == a[0] and b[1] > a[1])


def join(prev, line, gap):
    if not prev:
        return line
    return prev + ("\n" if gap else " ") + line


def parse(law, folder, log):
    path = folder / law["pdf"]
    secs, pre, cur, part = [], [], None, dict(part="", chapter="", topic="")
    last_note, last_top, group_open, used, total = None, None, False, 0, 0
    with pdfplumber.open(path) as pdf:
        for pno, page in enumerate(pdf.pages, 1):
            page = page.filter(lambda o: o.get("size", 0) < 30)          # drop the giant watermark letters
            words = page.extract_words(x_tolerance=1.5, extra_attrs=["fontname"])
            wide = {round(l["top"]): l["text"] for l in page.extract_text_lines(x_tolerance=4)}
            if law["schedule"] and pno >= law["schedule"][0]:
                cut = law["schedule"][1] if pno == law["schedule"][0] else 0
                words = [w for w in words if w["top"] < cut]
            total += sum(len(w["text"]) for w in words)
            notes, nums, body = [], [], []
            for w in words:
                m = NUM.match(w["text"])
                if 160 <= w["x0"] <= 176 and m:
                    nums.append((w["top"], m[1], m[2], w))
                elif w["x0"] < 160:
                    notes.append(w)
                else:
                    body.append(w)
            # a note can run past x=160 on the same printed line
            bl = []
            for l in lines_of(body):
                bl.append(list(l))
            # margin notes that sit inside the gap (Evidence Ordinance only)
            inner = []
            if law["body_x"] > 200:
                keep, lefts = [], [(l[0], l[1]) for l in bl]
                for w in body:
                    left = min(b["x0"] for b in body if abs(b["top"] - w["top"]) <= 3.5)
                    near = [x for t, x in lefts if x >= law["body_x"] and abs(t - w["top"]) < 60]
                    edge = min(near, default=law["body_x"]) - 6
                    side = pno > 5 and left < law["body_x"] and w["x0"] < edge and "Bold" not in w["fontname"]
                    (inner if side else keep).append(w)      # pages 1-5: ss.3 and 4 print the defined word there
                bl = [list(l) for l in lines_of(keep)]
            if pno == 1:
                first = nums[0][0] - 20
                pre = [l["text"] for l in page.extract_text_lines(x_tolerance=4) if l["top"] < first]
            # where each section starts in the list of body lines
            starts = {}
            for top, num, rest, w in nums:
                prev = secs[-1]["section_number"] if secs else None
                prev = list(starts.values())[-1][0] if starts else prev
                if not follows(prev, num):
                    log.append(f"{law['id']} p{pno}: number {num} after {prev}"); 
                i = min(range(len(bl)), key=lambda i: abs(bl[i][0] - top)) if bl else 0
                if bl and bl[i][0] < top - 6:
                    i += 1
                while i > 0 and i < len(bl) and bl[i][0] - bl[i-1][0] <= LINE_GAP and top - bl[i-1][0] < 130 \
                        and not is_heading(*bl[i-1][1:]) and i - 1 not in starts:
                    i -= 1
                    log.append(f"{law['id']} p{pno}: s.{num} text starts above its number")
                starts[i] = (num, rest, top)
            order = sorted(starts)
            tops = []          # (top, section) for attaching notes
            for i in range(len(bl) + 1):
                if i in starts:
                    num, rest, top = starts[i]
                    cur = dict(section_number=num, heading="", body=rest.strip(), part_heading=" > ".join(v for v in part.values() if v),
                               page=pno, runs=[], notes=[])
                    secs.append(cur); group_open = False; last_note = None
                    used += len(num) + 1 + len(rest)
                    tops.append((top, cur)); last_top = bl[i][0] if i < len(bl) else None
                if i == len(bl):
                    break
                top, x0, text, bold = bl[i]
                used += len(text.replace(" ", ""))
                if is_heading(x0, text, bold) and not (cur and cur["body"] == ""):
                    t = next((wide[k] for k in (round(top), round(top)-1, round(top)+1, round(top)-2, round(top)+2) if k in wide), text)
                    t = (t if bold else text).replace("l", "I").strip()
                    t = re.sub(r"^PART\s?([IVX]+)\b", r"PART \1", t)
                    level = "part" if re.match(r"PART [IVX]", t) else "chapter" if re.match(r"CHAPTER\b", t) else None
                    if not secs and not level and not group_open: continue
                    if level == "part": part.update(part=t, chapter="", topic=""); group_open = "part"
                    elif level == "chapter": part.update(chapter=t, topic=""); group_open = "chapter"
                    elif group_open: part[group_open] = (part[group_open] + " " + t).strip()
                    else: part["topic"] = t; group_open = "topic"
                    last_top = None
                    continue
                if cur is None: continue
                group_open = False
                if last_top is None or i == 0:
                    gap = bool(re.search(r"[.:;\-]$", cur["body"])) or bool(re.match(r"\(\w{1,4}\)|Provided|Illustration|Explanation", text))
                else:
                    gap = top - last_top > LINE_GAP
                if cur["body"] and i in starts:
                    cur["body"] += ("" if cur["body"].endswith("(") else " ") + text
                else:
                    cur["body"] = join(cur["body"], text, gap)
                last_top = top
            # margin notes
            prev_sec = secs[-1 - len(tops)] if len(secs) > len(tops) else None
            printed = [(l, False) for l in lines_of(notes)] + [(l, True) for l in lines_of(inner)]
            above = {False: -99, True: -99}
            for (top, x0, text, _), inner_note in printed:
                used += len(text.replace(" ", ""))
                new_run = top - above[inner_note] > LINE_GAP
                above[inner_note] = top
                if inner_note != (last_note[3] if last_note else None): last_note = None
                owner = prev_sec
                for t, s in tops:
                    if top >= t - 10 or (new_run and not inner_note and t - top <= 24): owner = s
                if last_note and last_note[1] == pno and not new_run: owner = owner if any(s is owner and top >= t - 10 for t, s in tops) else last_note[0]
                if owner is None: continue
                cont = last_note and last_note[0] is owner and last_note[3] == inner_note and \
                    ((last_note[1] == pno and top - last_note[2] < 24) or (last_note[1] == pno - 1 and top < 110 and last_note[2] > 640))
                if not cont and owner["runs"] and not inner_note and re.match(r"[a-z&]", text): cont = True
                if cont: owner["runs"][-1] += " " + text
                else: owner["runs"].append(text)
                last_note = (owner, pno, top, inner_note)
    for s in secs:
        finish(s)
    log.append(f"{law['id']}: {used} of {total} characters placed")
    return secs, pre, hashlib.sha256(path.read_bytes()).hexdigest()


def finish(s):
    """Turn the collected margin notes into a heading, other notes and amendment markers."""
    runs, events, side = s.pop("runs"), [], []
    for r in runs:
        for a, n, y in MARK.findall(r):
            e = dict(operation="unknown", instrument=f"{n}-{y}", year=int(y), amending_section=a.strip())
            if e not in events: events.append(e)
        r = re.sub(r"\s+", " ", MARK.sub(" ", r)).strip()
        if r: side.append(r)
    s["heading"] = s["heading"] or (side.pop(0) if side else "")
    s["margin_notes"], s["amendment_events"] = side, sorted(events, key=lambda e: e["year"])
    s["body"] = re.sub(r"[ \t]+", " ", s["body"]).strip()


def evidence_fix(secs):
    """ss.107 and 108 are printed as a loose box inside s.106, with the text of both below it."""
    s = next(x for x in secs if x["section_number"] == "106")
    i = re.search(r"Burden of\s+107", s["body"]).start()
    j = s["body"].index("When the question is whether a man is alive or dead")
    k = s["body"].index("Provided that when the question is whether a man is alive")
    full, note = s["body"], ["Number, heading and text were misplaced in our copy and were put back by hand."]
    s["body"] = full[:i].strip()
    def new(num, head, body, ev): return dict(section_number=num, heading=head, body=body.strip(), part_heading=s["part_heading"], page=60,
                                              notes=list(note), margin_notes=[], amendment_events=ev)
    at = secs.index(s) + 1
    secs[at:at] = [
        new("107", "Burden of proving death of person known to have been alive within thirty years.", full[j:k], []),
        new("108", "Burden of proving that person is alive who has not been heard of for one year.", full[k:],
            [dict(operation="unknown", instrument="10-1988", year=1988, amending_section="2")])]


def evidence_labels(secs):
    """ss.3 and 4 print the defined word beside the text; it comes out mixed into the first line."""
    by = {s["section_number"]: s for s in secs}
    for num, pairs in {"3": [("\nRelevant One fact", "\n'Relevant' - One fact"), ("'Facts in means and includes- issue'", "'Facts in issue' means and includes -"),
                             ("\nDocument 'Document'", "\n'Document'"), ("\nEvidence 'Evidence'", "\n'Evidence'"),
                             ("\nProved A fact", "\n'Proved' - A fact"), ("\nDisproved A fact", "\n'Disproved' - A fact"),
                             ("\nNot A fact is said not to be proved when it is neither proved nor Proved. disproved.",
                              "\n'Not proved' - A fact is said not to be proved when it is neither proved nor disproved.")],
                       "4": [("\nShall (2) Whenever it is directed by this Ordinance that the presume. court", "\n(2) Whenever it is directed by this Ordinance that the court"),
                             ("\nConclusive (3) When one fact is declared by this Ordinance to be proof. conclusive", "\n(3) When one fact is declared by this Ordinance to be conclusive")]}.items():
        for a, b in pairs:
            assert by[num]["body"].count(a) == 1, (num, a)
            by[num]["body"] = by[num]["body"].replace(a, b)
        by[num]["notes"].append("Margin words that were mixed into the text were put right by hand.")
    by["4"]["margin_notes"] += ["Shall presume.", "Conclusive proof."]


def partition_schedule(folder):
    """The court forms at the end of the Partition Law, one record per form."""
    law, lines = LAWS[0], []
    with pdfplumber.open(folder / law["pdf"]) as pdf:
        for pno in range(law["schedule"][0], len(pdf.pages) + 1):
            page = pdf.pages[pno - 1].filter(lambda o: 30 > o.get("size", 0) and o["x0"] > 140)   # without the margin column
            for l in page.extract_text_lines(x_tolerance=2.5):
                if pno == law["schedule"][0] and l["top"] < law["schedule"][1]: continue
                lines.append((pno, re.sub(r"\.{4,}", " ____ ", l["text"]).strip()))
    out = []
    for i, (pno, t) in enumerate(lines):
        nxt = lines[i + 1][1] if i + 1 < len(lines) else ""
        head = re.search(r"\b(FORM OF .*|REPORT BY GRAMA.*)$", t) or (re.match(r"\(Section \d+", nxt) and not re.search(r"SCHEDULE|FORM OF|^\(Sec", t) and re.match(r"(.+)$", t))
        if head: out.append(dict(heading=re.sub(r"^.*?\]\s+(?=[A-Z]{4})", "", head[1]), body="", page=pno))
        elif out: out[-1]["body"] = join(out[-1]["body"], t, True)
    return out


def partnership(folder):
    """One printed page in two columns, with margin notes on both outer edges."""
    path = folder / "21-1866-partnership-ordinance.pdf"
    with pdfplumber.open(path) as pdf:
        words = [w for w in pdf.pages[0].extract_words(x_tolerance=1.5, extra_attrs=["fontname"]) if 180 < w["top"] < 560]
    secs = []
    for lo, hi, nlo, nhi in ((70, 273.5, 0, 70), (273.5, 470, 470, 999)):
        col = [w for w in words if lo <= w["x0"] < hi]; side = [w for w in words if nlo <= w["x0"] < nhi]
        marks = []
        for top, x0, text, _ in lines_of(col):
            m = re.match(r"^(\d)\.\s+(.*)$", text)
            if m:
                secs.append(dict(section_number=m[1], heading="", body=m[2], part_heading="", page=1, runs=[], notes=[])); marks.append((top, secs[-1]))
            else: secs[-1]["body"] += " " + text
        for top, x0, text, _ in lines_of(side):
            owner = [s for t, s in marks if top >= t - 8]
            if owner:
                r = owner[-1]["runs"]
                if r: r[0] += " " + text
                else: r.append(text)
    for s in secs: finish(s)
    s3 = next(s for s in secs if s["section_number"] == "3")
    assert "B^-way of loan" in s3["body"]
    s3["body"] = s3["body"].replace("B^-way of loan", "by way of loan"); s3["heading"] = s3["heading"].replace("advancing'", "advancing")
    s3["notes"].append("Scanning error corrected by hand: 'B^-way' to 'by way'.")
    return secs, hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    folder, out = Path(sys.argv[1]), Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
    log, acts, rows, trace = [], [], [], dict(files={}, pages={})
    todo = []
    for law in LAWS:
        secs, pre, sha = parse(law, folder, log)
        if law["id"] == "14-1895": evidence_fix(secs); evidence_labels(secs)
        todo.append((law, secs, pre, sha))
    secs, sha = partnership(folder)
    todo.append((dict(id="21-1866", title="Partnership Ordinance", kind="Ordinance", year=1866, number=21), secs,
                 ["AN ORDINANCE TO AMEND AND DECLARE THE LAW RELATING TO PARTNERSHIP."], sha))
    for law, secs, pre, sha in todo:
        text = " ".join(pre)
        amended = [f"{n}-{y}" for n, y in re.findall(r"(\d+)\s+of\s+(\d{4})", text) if f"{n}-{y}" != law["id"]]
        long_title = re.search(r"\bAN? (?:LAW|ACT|ORDINANCE) TO .*?\.(?= |$)", text)
        label = f"{law['title']} No. {law['number']} of {law['year']}"
        gaps = {"14-1895": ["163"]}.get(law["id"], [])
        acts.append(dict(act_id=law["id"], kind="principal", title=law["title"], label=label, instrument_type=law["kind"], number=law["number"],
                         year=law["year"], long_title=long_title[0] if long_title else "", amended_by=amended, missing_sections=gaps,
                         missing_other=["All schedules (not in our copy)"] if law["id"] == "15-1987" else [],
                         n_sections=len(secs), verification_status="unverified"))
        trace["files"][law["id"]] = sha
        for s in secs:
            rows.append(dict(section_id=f"{law['id']}/s{s['section_number']}", act_id=law["id"], act_title=law["title"], part_heading=s["part_heading"],
                             section_number=s["section_number"], heading=s["heading"], body=s["body"], margin_notes=s["margin_notes"],
                             amendment_events=s["amendment_events"], is_schedule=False, notes=s["notes"]))
            trace["pages"][rows[-1]["section_id"]] = s["page"]
        if law["id"] == "21-1977":
            for i, f in enumerate(partition_schedule(folder), 1):
                rows.append(dict(section_id=f"21-1977/sch{i}", act_id="21-1977", act_title="Partition Law", part_heading="SECOND SCHEDULE", section_number=f"Schedule form {i}",
                                 heading=f["heading"], body=f["body"], margin_notes=[], amendment_events=[], is_schedule=True,
                                 notes=["Some lines are cut off at the right edge in our copy."]))
                trace["pages"][rows[-1]["section_id"]] = f["page"]
    for name, data in (("acts", acts), ("sections", rows)):
        (out / f"{name}.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in data))
    private = out.resolve().parents[1] / "private"; private.mkdir(exist_ok=True)      # not published, see .gitignore
    (private / "trace.json").write_text(json.dumps(trace, indent=1))
    print("\n".join(log)); print({a["act_id"]: a["n_sections"] for a in acts}, "records", len(rows))


if __name__ == "__main__":
    main()
