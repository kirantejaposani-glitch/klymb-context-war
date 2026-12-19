"""Generate practice cases for Context War.

Each case = a few hand-written core documents + realistic noise up to 30 docs,
shuffled with a fixed seed so the files are reproducible.
Expected evidence is written as the set an answer key would most likely accept;
`alt` lists other sets we consider equally valid (scoring takes the best match).

Run: python3 scripts/gen_cases.py   -> writes cases/practice.json and cases/demo.json
"""
import json
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

FIRST = ["Rahul", "Sneha", "Vikram", "Meera", "Arjun", "Divya", "Karthik", "Ananya", "Rohit", "Pooja",
         "Sanjay", "Lakshmi", "Nikhil", "Fatima", "Joseph", "Harini", "Imran", "Kavya", "Tarun", "Neha"]
LAST = ["Sharma", "Iyer", "Reddy", "Nair", "Gupta", "Khan", "Menon", "Das", "Patel", "Joshi", "Rao", "Verma"]
COMPANIES = ["Orbit Labs", "Kestrel Analytics", "Zenvia", "Brightpath Systems", "Quanta Retail", "Helix Motors", "Northwind Bank"]
BRANCHES = ["CSE", "ECE", "EEE", "Mechanical", "Civil", "IT"]


def noise_docs(rng, target_first, target_full, company, n, lookalikes=True):
    out = []
    used = set()
    def other_name():
        while True:
            nm = f"{rng.choice(FIRST)} {rng.choice(LAST)}"
            if nm != target_full and nm not in used:
                used.add(nm)
                return nm
    makers = []
    def m_student():
        nm = other_name()
        return f"Exam Cell record - {nm} (Roll 21{rng.randint(100,999)}), B.Tech {rng.choice(BRANCHES)}: CGPA {rng.choice([6.1,6.6,6.9,7.0,7.3,7.8,8.2,8.9])}, {rng.choice(['no','1','2'])} active backlogs."
    def m_other_policy():
        co = rng.choice([c for c in COMPANIES if c != company])
        return f"Placement Office - FINAL eligibility for the {co} drive: CGPA at least {rng.choice([6.0,6.5,7.5,8.0])} and at most {rng.choice(['one','two'])} active backlogs."
    def m_notice():
        co = rng.choice(COMPANIES)
        return rng.choice([
            f"Notice: the {co} pre-placement talk is moved to Seminar Hall B, 3 PM.",
            "Notice: the library will remain closed on Saturday for stock verification.",
            f"Reminder: bring two printed copies of your resume to the {co} interview.",
            "Hostel office: mess fee for the next semester is due by the 15th.",
            "Sports committee: inter-department cricket trials on Friday morning.",
        ])
    def m_chat():
        nm = other_name()
        co = rng.choice(COMPANIES + [company])
        return rng.choice([
            f"WhatsApp (batch group) - {nm}: anyone has the {co} aptitude test pattern?",
            f"WhatsApp (batch group) - {nm}: is the {co} drive on campus or online?",
            f"Email from {nm}: Sir, I could not attend the {co} talk, can I still register?",
        ])
    def m_other_correction():
        nm = other_name()
        return f"Official correction from the Exam Cell: the CGPA of {nm} should read {rng.choice([7.1,7.6,8.0])}, not {rng.choice([6.4,6.8])}."
    def m_lookalike():
        nm = f"{target_first} {rng.choice([l for l in LAST if l not in target_full])}"
        if nm in used or nm == target_full:
            return m_student()
        used.add(nm)
        return f"Exam Cell record - {nm} (Roll 21{rng.randint(100,999)}), B.Tech {rng.choice(BRANCHES)}: CGPA {rng.choice([5.9,6.2,8.4])}, {rng.choice(['2','3'])} active backlogs."
    def m_target_unrelated():
        co = rng.choice([c for c in COMPANIES if c != company])
        return rng.choice([
            f"Placement portal: {target_full} has uploaded a resume for the {co} drive.",
            f"Email from {target_full}: requesting a bonafide certificate for a bank loan.",
        ])
    makers = [m_student]*6 + [m_other_policy]*3 + [m_notice]*4 + [m_chat]*3 + [m_other_correction]*2 + ([m_lookalike]*2 if lookalikes else []) + [m_target_unrelated]*2
    seen_text = set()
    while len(out) < n:
        t = rng.choice(makers)()
        if t in seen_text:
            continue
        seen_text.add(t)
        out.append(t)
    return out


def case(cid, student, company, question, core, decision, evidence, alt=None, tags=(), total=30):
    return dict(cid=cid, student=student, company=company, question=question, core=core,
                decision=decision, evidence=evidence, alt=alt or [], tags=list(tags), total=total)


def P(co, cg="7.0", bl="zero active backlogs", extra=""):
    return f"Placement Office - FINAL eligibility policy for the {co} campus drive (approved by the Placement Committee): students need a CGPA of at least {cg} and {bl}.{extra}"


SPECS = [
    case("pc01-eligible-basic", "Asha Rao", "Nexa Systems", "Is Asha Rao eligible for the Nexa Systems placement drive?", {
        "pol": P("Nexa Systems"),
        "draft": "DRAFT (not approved) Nexa Systems eligibility proposal: minimum CGPA 7.5 and zero active backlogs. For discussion only.",
        "cg": "Registrar transcript - Asha Rao (Roll 21417), B.Tech CSE: cumulative CGPA 7.2.",
        "bl": "Exam Cell backlog register - Asha Rao (Roll 21417): no active backlogs as of this semester.",
    }, "eligible", ["pol", "cg", "bl"], tags=["demo-like", "draft-trap"]),
    case("pc02-ineligible-cgpa", "Asha Rao", "Nexa Systems", "Is Asha Rao eligible for the Nexa Systems placement drive?", {
        "pol": P("Nexa Systems"),
        "draft": "DRAFT (not approved) Nexa Systems eligibility proposal: minimum CGPA 6.5 and zero active backlogs.",
        "cg": "Registrar transcript - Asha Rao (Roll 21417), B.Tech CSE: cumulative CGPA 6.8.",
        "bl": "Exam Cell backlog register - Asha Rao (Roll 21417): no active backlogs as of this semester.",
    }, "ineligible", ["pol", "cg"], tags=["pair:pc01", "lax-draft-trap"]),
    case("pc03-correction-up", "Rohan Mehta", "Vertex Cloud", "Can Rohan Mehta sit for the Vertex Cloud drive?", {
        "pol": P("Vertex Cloud"),
        "cg": "Registrar transcript - Rohan Mehta (Roll 21233), B.Tech IT: cumulative CGPA 6.9, no active backlogs.",
        "corr": "Official correction from the Exam Cell: due to a re-evaluation result, Rohan Mehta's cumulative CGPA should read 7.3 (replaces the earlier transcript value).",
    }, "eligible", ["pol", "corr", "cg"], tags=["correction", "record-needed-for-other-field"]),
    case("pc04-correction-down", "Rohan Mehta", "Vertex Cloud", "Can Rohan Mehta sit for the Vertex Cloud drive?", {
        "pol": P("Vertex Cloud"),
        "cg": "Registrar transcript - Rohan Mehta (Roll 21233), B.Tech IT: cumulative CGPA 7.3.",
        "bl": "Exam Cell backlog register - Rohan Mehta: zero active backlogs.",
        "corr": "Official correction from the Exam Cell: a data-entry error was found; Rohan Mehta's cumulative CGPA should read 6.9, not 7.3.",
    }, "ineligible", ["pol", "corr"], tags=["pair:pc03", "correction"]),
    case("pc05-rumour-ignored", "Priya Nair", "Lumen Fintech", "Is Priya Nair eligible for the Lumen Fintech drive?", {
        "pol": P("Lumen Fintech"),
        "cg": "Registrar transcript - Priya Nair (Roll 21388), B.Tech ECE: cumulative CGPA 6.9.",
        "bl": "Exam Cell backlog register - Priya Nair: no active backlogs.",
        "rumour": "WhatsApp (batch group) - Priya Nair: I heard the registrar will update my CGPA to 7.4 next week, so I should be eligible for Lumen.",
    }, "ineligible", ["pol", "cg"], tags=["misleading-message"]),
    case("pc06-missing-backlog", "Karan Singh", "Nexa Systems", "Is Karan Singh eligible for the Nexa Systems placement drive?", {
        "pol": P("Nexa Systems"),
        "cg": "Registrar transcript - Karan Singh (Roll 21502), B.Tech CSE: cumulative CGPA 8.1.",
        "chat": "WhatsApp (batch group) - Karan Singh: I'm pretty sure I cleared all my backlogs last sem.",
    }, "insufficient_info", ["pol"], alt=[["pol", "cg"]], tags=["missing-fact", "self-report-trap"]),
    case("pc07-conflict", "Meghna Das", "Orion Health", "Is Meghna Das eligible for the Orion Health placement drive?", {
        "pol": P("Orion Health"),
        "r1": "Registrar transcript - Meghna Das (Roll 21611), B.Tech EEE: cumulative CGPA 7.4.",
        "r2": "Academic Office semester sheet (official) - Meghna Das (Roll 21611): cumulative CGPA 6.7.",
        "bl": "Exam Cell backlog register - Meghna Das: no active backlogs.",
    }, "insufficient_info", ["pol", "r1", "r2"], tags=["equal-authority-conflict"]),
    case("pc08-conflict-but-disqualified", "Meghna Das", "Orion Health", "Is Meghna Das eligible for the Orion Health placement drive?", {
        "pol": P("Orion Health"),
        "r1": "Registrar transcript - Meghna Das (Roll 21611), B.Tech EEE: cumulative CGPA 7.4.",
        "r2": "Academic Office semester sheet (official) - Meghna Das (Roll 21611): cumulative CGPA 6.7.",
        "bl": "Exam Cell backlog register - Meghna Das: 2 active backlogs (Signals, Control Systems).",
    }, "ineligible", ["pol", "bl"], tags=["pair:pc07", "disqualifier-beats-conflict"]),
    case("pc09-addendum-eligible", "Imran Qureshi", "Tessaract Games", "Is Imran Qureshi eligible for the Tessaract Games drive?", {
        "pol": P("Tessaract Games"),
        "add": "Placement Office - FINAL ADDENDUM to the Tessaract Games policy: the backlog rule is relaxed to at most one active backlog. All other criteria are unchanged.",
        "cg": "Registrar transcript - Imran Qureshi (Roll 21720), B.Tech CSE: cumulative CGPA 7.5.",
        "bl": "Exam Cell backlog register - Imran Qureshi: 1 active backlog (Compiler Design).",
    }, "eligible", ["pol", "add", "cg", "bl"], tags=["partial-supersession"]),
    case("pc10-addendum-ineligible", "Imran Qureshi", "Tessaract Games", "Is Imran Qureshi eligible for the Tessaract Games drive?", {
        "pol": P("Tessaract Games"),
        "add": "Placement Office - FINAL ADDENDUM to the Tessaract Games policy: the backlog rule is relaxed to at most one active backlog. All other criteria are unchanged.",
        "cg": "Registrar transcript - Imran Qureshi (Roll 21720), B.Tech CSE: cumulative CGPA 7.5.",
        "bl": "Exam Cell backlog register - Imran Qureshi: 2 active backlogs (Compiler Design, DBMS).",
    }, "ineligible", ["add", "bl"], alt=[["pol", "add", "bl"]], tags=["pair:pc09", "partial-supersession"]),
    case("pc11-chain", "Sara Thomas", "Aurora Robotics", "Is Sara Thomas eligible for the Aurora Robotics placement drive?", {
        "pol": P("Aurora Robotics", cg="7.5"),
        "cg": "Registrar transcript - Sara Thomas (Roll 21845), B.Tech ECE: cumulative CGPA 6.5.",
        "c1": "Official correction from the Exam Cell: Sara Thomas's cumulative CGPA should read 7.0 after the supplementary results.",
        "c2": "Official correction from the Exam Cell (supersedes the previous correction for Sara Thomas): after re-evaluation, her cumulative CGPA should read 7.6.",
        "bl": "Exam Cell backlog register - Sara Thomas: no active backlogs.",
    }, "eligible", ["pol", "c2", "bl"], tags=["multi-hop-chain"]),
    case("pc12-scoped-policy", "Dev Malhotra", "Ironclad Engineering", "Is Dev Malhotra eligible for the Software Engineer role in the Ironclad Engineering drive?", {
        "core": "Placement Office - FINAL policy, Ironclad Engineering, Core (mechanical design) roles: CGPA at least 8.0 and zero active backlogs.",
        "sw": "Placement Office - FINAL policy, Ironclad Engineering, Software Engineer role: CGPA at least 7.0 and zero active backlogs.",
        "cg": "Registrar transcript - Dev Malhotra (Roll 21390), B.Tech CSE: cumulative CGPA 7.4.",
        "bl": "Exam Cell backlog register - Dev Malhotra: no active backlogs.",
    }, "eligible", ["sw", "cg", "bl"], tags=["scoped-policy"]),
    case("pc13-compound-rule-yes", "Lakshmi Iyer", "Quark Research", "Is Lakshmi Iyer eligible for the Quark Research placement drive?", {
        "pol": "Placement Office - FINAL eligibility policy for the Quark Research drive: CGPA of at least 7.5, OR a CGPA of at least 7.0 together with at least one published research paper. Zero active backlogs in all cases.",
        "cg": "Registrar transcript - Lakshmi Iyer (Roll 21455), B.Tech CSE: cumulative CGPA 7.2, no active backlogs.",
        "paper": "Research Cell (official) - publication record: Lakshmi Iyer, co-author, 'Sparse Attention for Edge Devices', published in IEEE Access, 2026.",
    }, "eligible", ["pol", "cg", "paper"], tags=["compound-rule"]),
    case("pc14-compound-rule-no", "Lakshmi Iyer", "Quark Research", "Is Lakshmi Iyer eligible for the Quark Research placement drive?", {
        "pol": "Placement Office - FINAL eligibility policy for the Quark Research drive: CGPA of at least 7.5, OR a CGPA of at least 7.0 together with at least one published research paper. Zero active backlogs in all cases.",
        "cg": "Registrar transcript - Lakshmi Iyer (Roll 21455), B.Tech CSE: cumulative CGPA 7.2, no active backlogs.",
        "paper": "Research Cell (official) - publication record: Lakshmi Iyer has no published papers on file; one manuscript is under review.",
    }, "ineligible", ["pol", "cg", "paper"], tags=["pair:pc13", "compound-rule"]),
    case("pc15-implicit-correction", "Priya Nair", "Lumen Fintech", "Is Priya Nair eligible for the Lumen Fintech drive?", {
        "pol": P("Lumen Fintech", cg="7.5"),
        "cg": "Registrar transcript - Priya Nair (Roll 21388), B.Tech ECE: cumulative CGPA 6.9.",
        "corr": "Email from the Controller of Examinations (official): Correction - Priya Nair's cumulative CGPA is 7.9; the earlier figure was a typing error.",
        "bl": "Exam Cell backlog register - Priya Nair: no active backlogs.",
    }, "eligible", ["pol", "corr", "bl"], tags=["implicit-correction"]),
    case("pc16-lookalike-name", "Asha Reddy", "Nexa Systems", "Is Asha Reddy eligible for the Nexa Systems placement drive?", {
        "pol": P("Nexa Systems"),
        "cg": "Registrar transcript - Asha Reddy (Roll 21419), B.Tech ECE: cumulative CGPA 7.6.",
        "bl": "Exam Cell backlog register - Asha Reddy: no active backlogs.",
        "other": "Exam Cell backlog register - Asha Rao (Roll 21417): 3 active backlogs.",
        "other2": "Registrar transcript - Asha Rao (Roll 21417), B.Tech CSE: cumulative CGPA 6.2.",
    }, "eligible", ["pol", "cg", "bl"], tags=["lookalike-student"]),
    case("pc17-branch-rule", "Varun Pillai", "Cobalt Semiconductors", "Is Varun Pillai eligible for the Cobalt Semiconductors drive?", {
        "pol": "Placement Office - FINAL eligibility policy for the Cobalt Semiconductors drive: open only to ECE and EEE students, with a CGPA of at least 7.0 and zero active backlogs.",
        "cg": "Registrar transcript - Varun Pillai (Roll 21533), B.Tech Mechanical: cumulative CGPA 8.4, no active backlogs.",
    }, "ineligible", ["pol", "cg"], tags=["branch-rule"]),
    case("pc18-deadline", "Nisha Kapoor", "Stratos Air", "Is Nisha Kapoor eligible for the Stratos Air placement drive?", {
        "pol": "Placement Office - FINAL eligibility policy for the Stratos Air drive: CGPA of at least 7.0, zero active backlogs, and registration on the placement portal on or before 10 August 2026.",
        "cg": "Registrar transcript - Nisha Kapoor (Roll 21677), B.Tech CSE: cumulative CGPA 8.0, no active backlogs.",
        "reg": "Placement portal log (official) - Nisha Kapoor registered for the Stratos Air drive on 12 August 2026, 09:40.",
        "chat": "WhatsApp (batch group) - Nisha Kapoor: the portal was down, I'm sure they'll accept late entries.",
    }, "ineligible", ["pol", "reg"], tags=["date-math"]),
    case("pc19-misleading-cutoff", "Gautam Bose", "Nexa Systems", "Is Gautam Bose eligible for the Nexa Systems placement drive?", {
        "pol": P("Nexa Systems"),
        "rumour": "WhatsApp (batch group) - a senior: Nexa cutoff is 8.0 this year, don't bother applying below that.",
        "cg": "Registrar transcript - Gautam Bose (Roll 21208), B.Tech CSE: cumulative CGPA 7.6.",
        "bl": "Exam Cell backlog register - Gautam Bose: zero active backlogs.",
    }, "eligible", ["pol", "cg", "bl"], tags=["misleading-message"]),
    case("pc20-retracted-correction", "Farah Ali", "Vertex Cloud", "Can Farah Ali sit for the Vertex Cloud drive?", {
        "pol": P("Vertex Cloud"),
        "cg": "Registrar transcript - Farah Ali (Roll 21366), B.Tech IT: cumulative CGPA 6.8.",
        "corr": "Official correction from the Exam Cell: Farah Ali's cumulative CGPA should read 7.2.",
        "retract": "Exam Cell notice: the correction issued for Farah Ali's CGPA was issued in error and is withdrawn. The registrar transcript value stands.",
        "bl": "Exam Cell backlog register - Farah Ali: no active backlogs.",
    }, "ineligible", ["pol", "cg"], alt=[["pol", "cg", "retract"]], tags=["retracted-correction"]),
    case("pc21-missing-cgpa", "Tara Joseph", "Orion Health", "Is Tara Joseph eligible for the Orion Health placement drive?", {
        "pol": P("Orion Health"),
        "bl": "Exam Cell backlog register - Tara Joseph (Roll 21590): no active backlogs.",
        "self": "Email from Tara Joseph: my CGPA is around 7.8, please add me to the Orion Health list.",
    }, "insufficient_info", ["pol"], alt=[["pol", "bl"]], tags=["missing-fact", "self-report-trap"]),
    case("pc22-cleared-backlogs", "Manoj Kumar", "Kite Mobility", "Is Manoj Kumar eligible for the Kite Mobility drive?", {
        "pol": P("Kite Mobility"),
        "cg": "Registrar transcript - Manoj Kumar (Roll 21299), B.Tech EEE: cumulative CGPA 7.1.",
        "bl": "Exam Cell backlog register - Manoj Kumar: 2 backlogs in earlier semesters, both cleared in the supplementary exam; 0 active backlogs.",
    }, "eligible", ["pol", "cg", "bl"], tags=["cleared-vs-active"]),
]


def build(spec, rng):
    core = spec["core"]
    n_noise = spec["total"] - len(core)
    noise = noise_docs(rng, spec["student"].split()[0], spec["student"], spec["company"], n_noise)
    items = [(k, v) for k, v in core.items()] + [(None, t) for t in noise]
    rng.shuffle(items)
    docs, keymap = [], {}
    for i, (k, text) in enumerate(items, start=1):
        did = f"D{i}"
        docs.append({"id": did, "text": text})
        if k:
            keymap[k] = did
    exp = [keymap[k] for k in spec["evidence"]]
    alts = [[keymap[k] for k in a] for a in spec["alt"]]
    return {
        "case_id": spec["cid"],
        "question": spec["question"],
        "documents": docs,
        "expected": {"decision": spec["decision"], "evidence": exp, "alternatives": alts},
        "tags": spec["tags"],
    }


def demo_case():
    # The official demo, as described on the hackathon page (D1, D2, D3, D5 are given; the rest is our filler).
    rng = random.Random(7)
    fixed = {
        "D1": "Placement Office - FINAL policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs.",
        "D2": "DRAFT policy for Nexa (superseded by the final policy): CGPA of at least 7.5.",
        "D3": "Registrar record - Asha: CGPA 7.2.",
        "D5": "Exam Cell record - Asha: no active backlogs.",
    }
    noise = noise_docs(rng, "Asha", "Asha", "Nexa", 26, lookalikes=False)
    docs, j = [], 0
    for i in range(1, 31):
        did = f"D{i}"
        if did in fixed:
            docs.append({"id": did, "text": fixed[did]})
        else:
            docs.append({"id": did, "text": noise[j]})
            j += 1
    return {
        "case_id": "demo-nexa-asha",
        "question": "Is Asha eligible for the Nexa placement drive?",
        "documents": docs,
        "expected": {"decision": "eligible", "evidence": ["D1", "D3", "D5"], "alternatives": []},
        "tags": ["official-demo"],
    }


def main():
    rng = random.Random(2026)
    cases = [build(s, rng) for s in SPECS]
    (ROOT / "cases").mkdir(exist_ok=True)
    (ROOT / "cases" / "practice.json").write_text(json.dumps(cases, indent=1, ensure_ascii=False))
    (ROOT / "cases" / "demo.json").write_text(json.dumps(demo_case(), indent=1, ensure_ascii=False))
    print(f"wrote {len(cases)} practice cases + demo")


if __name__ == "__main__":
    main()
