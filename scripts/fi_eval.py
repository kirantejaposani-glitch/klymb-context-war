#!/usr/bin/env python3
"""
Small eval set with Future AGI's ai-evaluation SDK (local metrics, no API key needed).

Sends a few practice cases to the app's official endpoint and checks each answer with three evals:
  valid_output   json_schema   reply is exactly {decision, evidence}, 1-5 ids
  decision       equals        decision matches the answer key
  evidence       contains_all  every id of the answer key's minimal proof is cited
It also prints the official Klymb score (40 for the decision + up to 60 for evidence overlap).

  pip install -r scripts/requirements-eval.txt
  python scripts/fi_eval.py                                   # live app, 6 cases
  python scripts/fi_eval.py http://localhost:3000 --n 22      # local app, all cases
"""
import argparse
import json
import pathlib
import time
import urllib.request

from fi.evals import evaluate

ROOT = pathlib.Path(__file__).resolve().parent.parent
LIVE = "https://klymb-context-war-delta.vercel.app"

SCHEMA = {
    "type": "object",
    "required": ["decision", "evidence"],
    "additionalProperties": False,
    "properties": {
        "decision": {"enum": ["eligible", "ineligible", "insufficient_info"]},
        "evidence": {"type": "array", "minItems": 1, "maxItems": 5, "items": {"type": ["string", "number"]}},
    },
}


def ask(base, case):
    body = json.dumps({k: case[k] for k in ("case_id", "question", "documents")}).encode()
    req = urllib.request.Request(f"{base}/api/context-war", data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=70) as r:
        return r.read().decode()


def official_score(ans, exp):
    dec = 40 if ans.get("decision") == exp["decision"] else 0
    sub = [str(x) for x in ans.get("evidence") or []]
    ev = 0.0
    for s in [exp["evidence"], *exp.get("alternatives", [])]:
        if sub:
            ev = max(ev, 120 * len([x for x in sub if x in s]) / (len(sub) + len(s)))
    return dec + ev


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("base", nargs="?", default=LIVE)
    ap.add_argument("--n", type=int, default=6, help="number of practice cases")
    ap.add_argument("--delay", type=float, default=7.0, help="seconds between cases (Gemini free tier is ~10 requests a minute)")
    a = ap.parse_args()
    base = a.base.rstrip("/")

    cases = json.loads((ROOT / "cases" / "practice.json").read_text())
    # Spread the sample over the case list so every case type is covered.
    step = max(1, len(cases) // a.n)
    cases = cases[::step][: a.n]

    rows = []
    for i, c in enumerate(cases):
        if i:
            time.sleep(a.delay)
        t0 = time.time()
        raw = ask(base, c)
        ms = int((time.time() - t0) * 1000)
        ans = json.loads(raw)
        exp = c["expected"]
        # Pad ids with spaces so "D1" does not match inside "D12".
        cited = " " + " ".join(str(x) for x in ans.get("evidence") or []) + " "
        r_valid = evaluate("json_schema", output=raw, schema=SCHEMA)
        r_dec = evaluate("equals", output=str(ans.get("decision")), expected_output=exp["decision"])
        r_ev = evaluate("contains_all", output=cited, keywords=[f" {x} " for x in exp["evidence"]])
        rows.append({
            "case": c["case_id"],
            "expected": exp["decision"],
            "got": ans.get("decision"),
            "evidence": ans.get("evidence"),
            "valid_output": r_valid.score,
            "decision": r_dec.score,
            "evidence_complete": r_ev.score,
            "official": round(official_score(ans, exp), 1),
            "ms": ms,
        })
        r = rows[-1]
        print(f"{r['case']:<8} valid={r['valid_output']:.0f} decision={r['decision']:.0f} evidence={r['evidence_complete']:.0f} official={r['official']:>5}  {r['got']} {r['evidence']}  {ms} ms")

    n = len(rows)
    summary = {
        "app": base,
        "cases": n,
        "valid_output": sum(r["valid_output"] for r in rows) / n,
        "decision_accuracy": sum(r["decision"] for r in rows) / n,
        "evidence_complete": sum(r["evidence_complete"] for r in rows) / n,
        "official_mean": round(sum(r["official"] for r in rows) / n, 1),
    }
    print(json.dumps(summary, indent=2))
    out = ROOT / "eval-results"
    out.mkdir(exist_ok=True)
    (out / "fi-eval.json").write_text(json.dumps({"summary": summary, "rows": rows}, indent=2))


if __name__ == "__main__":
    main()
