"use client";

import { useMemo, useState } from "react";
import practice from "@/cases/practice.json";
import demo from "@/cases/demo.json";
import { scoreCase } from "@/lib/score";

type Doc = { id: string; text: string };
type Case = {
  case_id: string;
  question: string;
  documents: Doc[];
  expected?: { decision: string; evidence: string[]; alternatives?: string[][] };
  tags?: string[];
};
type Label = { id: string; status: string; superseded_by?: string | null; note?: string };
type Check = { criterion: string; required: string; found: string; result: string; ids: string[] };
type Result = {
  decision: string;
  evidence: (string | number)[];
  reason: string;
  checks: Check[];
  records: Label[];
  engine: string;
  calls: number;
  guardMutations: number;
  notes: string[];
  ms: number;
  docs: Doc[];
  promptVersion: string;
};

const CASES: Case[] = [demo as Case, ...(practice as Case[])];

const DECISION_TEXT: Record<string, string> = {
  eligible: "Eligible",
  ineligible: "Not eligible",
  insufficient_info: "Not enough information",
};

export default function Home() {
  const [pick, setPick] = useState(CASES[0].case_id);
  const [json, setJson] = useState(() => JSON.stringify(stripExpected(CASES[0]), null, 2));
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [showNoise, setShowNoise] = useState(false);
  type SuiteRow = { id: string; expected: string; got: string; score: number; engine: string; ms: number };
  const [suite, setSuite] = useState<SuiteRow[]>([]);
  const [suiteBusy, setSuiteBusy] = useState(false);

  // Runs every practice case against /api/analyze, paced for the Gemini free tier, and scores each with the official formula.
  async function runAll() {
    setSuiteBusy(true);
    setSuite([]);
    const rows: SuiteRow[] = [];
    for (const c of CASES) {
      const t0 = Date.now();
      let row: SuiteRow;
      try {
        const r = await fetch("/api/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(stripExpected(c)) });
        const a = (await r.json()) as Result;
        const s = c.expected ? scoreCase({ decision: a.decision, evidence: a.evidence }, c.expected, c.documents.map((d) => String(d.id))) : null;
        row = { id: c.case_id, expected: c.expected ? `${c.expected.decision} ${c.expected.evidence.join(",")}` : "", got: `${a.decision} ${(a.evidence || []).join(",")}`, score: s ? Math.round(s.total * 10) / 10 : 0, engine: a.engine, ms: Date.now() - t0 };
      } catch (e) {
        row = { id: c.case_id, expected: "", got: `error: ${(e as Error).message}`, score: 0, engine: "error", ms: Date.now() - t0 };
      }
      rows.push(row);
      setSuite([...rows]);
      const wait = 6500 - (Date.now() - t0);
      if (wait > 0) await new Promise((res) => setTimeout(res, wait));
    }
    setSuiteBusy(false);
  }

  const current = CASES.find((c) => c.case_id === pick);

  function choose(id: string) {
    setPick(id);
    const c = CASES.find((x) => x.case_id === id);
    if (c) setJson(JSON.stringify(stripExpected(c), null, 2));
    setRes(null);
    setErr("");
  }

  async function run() {
    setBusy(true);
    setErr("");
    setRes(null);
    try {
      const body = JSON.parse(json);
      const r = await fetch("/api/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`Server answered ${r.status}`);
      setRes(await r.json());
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const groups = useMemo(() => (res ? group(res) : null), [res]);
  const score = useMemo(() => {
    if (!res || !current?.expected) return null;
    try {
      const sentIds = (JSON.parse(json).documents ?? []).map((d: Doc) => String(d.id));
      return scoreCase({ decision: res.decision, evidence: res.evidence }, current.expected, sentIds);
    } catch {
      return null;
    }
  }, [res, current, json]);

  return (
    <main>
      <header>
        <h1>Context War</h1>
        <p className="sub">
          A placement-office agent that reads ~30 messy records, ignores drafts, rumours and superseded data, decides if a student qualifies, and cites the
          smallest set of records that proves it.
        </p>
      </header>

      <section className="panel">
        <div className="row">
          <label htmlFor="case">Test case</label>
          <select id="case" value={pick} onChange={(e) => choose(e.target.value)}>
            {CASES.map((c) => (
              <option key={c.case_id} value={c.case_id}>
                {c.case_id} {c.tags?.length ? `(${c.tags.join(", ")})` : ""}
              </option>
            ))}
            <option value="custom">Custom JSON (paste below)</option>
          </select>
          <button onClick={run} disabled={busy}>
            {busy ? "Reading the packet…" : "Run agent"}
          </button>
        </div>
        <details>
          <summary>Request JSON (edit or paste your own case)</summary>
          <textarea value={json} onChange={(e) => { setJson(e.target.value); setPick("custom"); }} spellCheck={false} rows={14} />
        </details>
        {current && <p className="q">❓ {current.question}</p>}
        {err && <p className="err">{err}</p>}
      </section>

      {res && groups && (
        <>
          <section className={`panel verdict ${res.decision}`}>
            <div className="verdict-top">
              <span className="badge big">{DECISION_TEXT[res.decision] ?? res.decision}</span>
              <span className="ev">
                Evidence:{" "}
                {res.evidence.map((e) => (
                  <code key={String(e)}>{String(e)}</code>
                ))}
              </span>
              {score && (
                <span className="score" title="Official formula: 40 for decision + 120 × matching ÷ (submitted + expected)">
                  Practice score {score.total.toFixed(0)}/100
                </span>
              )}
            </div>
            {res.reason && <p>{res.reason}</p>}
            {current?.expected && (
              <p className="muted">
                Answer key: {DECISION_TEXT[current.expected.decision]} · {current.expected.evidence.join(", ")}
              </p>
            )}
            {res.checks.length > 0 && (
              <table>
                <thead>
                  <tr>
                    <th>Rule</th>
                    <th>Required</th>
                    <th>Found</th>
                    <th>Result</th>
                    <th>Docs</th>
                  </tr>
                </thead>
                <tbody>
                  {res.checks.map((c, i) => (
                    <tr key={i}>
                      <td>{c.criterion}</td>
                      <td>{c.required}</td>
                      <td>{c.found}</td>
                      <td>
                        <span className={`pill ${c.result}`}>{c.result}</span>
                      </td>
                      <td>{c.ids.join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="diff">
            <Column title="Cited proof" hint="the minimal set returned by the API" docs={groups.cited} kind="cited" />
            <Column title="Active but not needed" hint="true and relevant, but not required to prove the answer" docs={groups.unused} kind="unused" />
            <Column title="Superseded or ignored" hint="drafts, rumours, corrected or withdrawn records" docs={groups.dead} kind="dead" />
          </section>

          <section className="panel">
            <button className="link" onClick={() => setShowNoise((s) => !s)}>
              {showNoise ? "Hide" : "Show"} {groups.noise.length} unrelated documents
            </button>
            {showNoise && (
              <ul className="noise">
                {groups.noise.map((d) => (
                  <li key={d.id}>
                    <code>{d.id}</code> {d.text}
                  </li>
                ))}
              </ul>
            )}
            <p className="muted small">
              Engine: {res.engine} · {res.calls} model call(s) · {res.guardMutations ?? 0} guardrail change(s) · {res.ms} ms · prompt {res.promptVersion}
              {res.notes.length > 0 && <> · guardrail: {res.notes.join("; ")}</>}
            </p>
          </section>
        </>
      )}

      <section className="panel">
        <div className="row">
          <h3 style={{ margin: 0 }}>All practice cases</h3>
          <button onClick={runAll} disabled={suiteBusy || busy}>
            {suiteBusy ? `Running ${suite.length + 1} of ${CASES.length}…` : "Run all practice cases"}
          </button>
        </div>
        {suite.length > 0 && (
          <>
            <p id="suite-summary">
              Average {(suite.reduce((t, r) => t + r.score, 0) / suite.length).toFixed(1)} / 100 over {suite.length} case(s) · decisions right{" "}
              {suite.filter((r) => r.expected && r.got.split(" ")[0] === r.expected.split(" ")[0]).length} · answered by the AI model{" "}
              {suite.filter((r) => r.engine.startsWith("llm:")).length} of {suite.length}
            </p>
            <table>
              <thead>
                <tr><th>Case</th><th>Expected</th><th>Got</th><th>Score</th><th>Engine</th><th>ms</th></tr>
              </thead>
              <tbody>
                {suite.map((r) => (
                  <tr key={r.id}><td>{r.id}</td><td>{r.expected}</td><td>{r.got}</td><td>{r.score}</td><td>{r.engine}</td><td>{r.ms}</td></tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section className="panel small">
        <h3>API</h3>
        <pre>{`POST /api/context-war
{ "case_id": "demo-1", "question": "...", "documents": [ { "id": "D1", "text": "..." }, ... ] }

-> { "decision": "eligible" | "ineligible" | "insufficient_info", "evidence": ["D1", "D3", "D5"] }`}</pre>
        <p className="muted">/api/analyze takes the same body and also returns the rule checks and record labels shown above.</p>
      </section>
    </main>
  );
}

function stripExpected(c: Case) {
  return { case_id: c.case_id, question: c.question, documents: c.documents };
}

type Row = Doc & { label?: Label };

function group(res: Result) {
  const cited = new Set(res.evidence.map(String));
  const lab = new Map(res.records.map((r) => [r.id, r]));
  const out = { cited: [] as Row[], unused: [] as Row[], dead: [] as Row[], noise: [] as Row[] };
  const order = res.evidence.map(String);
  for (const d of res.docs) {
    const l = lab.get(d.id);
    const row = { ...d, label: l };
    if (cited.has(d.id)) out.cited.push(row);
    else if (!l || l.status === "irrelevant") out.noise.push(row);
    else if (l.status === "active" || l.status === "amended") out.unused.push(row);
    else out.dead.push(row);
  }
  out.cited.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return out;
}

function Column({ title, hint, docs, kind }: { title: string; hint: string; docs: Row[]; kind: string }) {
  return (
    <div className={`col ${kind}`}>
      <h3>
        {title} <span className="count">{docs.length}</span>
      </h3>
      <p className="muted small">{hint}</p>
      {docs.length === 0 && <p className="muted small">None</p>}
      {docs.map((d) => (
        <div key={d.id} className="doc">
          <div className="doc-head">
            <code>{d.id}</code>
            {d.label && kind === "dead" && (
              <span className="tag">{d.label.status === "superseded" && d.label.superseded_by ? `replaced by ${d.label.superseded_by}` : d.label.status}</span>
            )}
          </div>
          <p className={kind === "dead" ? "strike" : ""}>{d.text}</p>
          {d.label?.note && <p className="note">{d.label.note}</p>}
        </div>
      ))}
    </div>
  );
}
