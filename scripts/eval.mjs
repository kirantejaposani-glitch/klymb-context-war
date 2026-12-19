#!/usr/bin/env node
/**
 * Score the app on the practice cases with the official formula.
 *   node scripts/eval.mjs                      -> http://localhost:3000
 *   node scripts/eval.mjs https://your-app.vercel.app
 *   node scripts/eval.mjs URL --only pc07 --delay 7000
 * Writes eval-results/<timestamp>.json and prints a table.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const base = (args.find((a) => a.startsWith("http")) || "http://localhost:3000").replace(/\/$/, "");
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const only = opt("--only", "");
const delay = Number(opt("--delay", "0"));
const file = opt("--cases", path.join(here, "..", "cases", "practice.json"));

let cases = JSON.parse(fs.readFileSync(file, "utf8"));
if (!Array.isArray(cases)) cases = [cases];
if (only) cases = cases.filter((c) => c.case_id.includes(only));

function validate(a, ids) {
  if (!["eligible", "ineligible", "insufficient_info"].includes(a?.decision)) return "bad decision";
  const ev = a?.evidence;
  if (!Array.isArray(ev) || ev.length < 1 || ev.length > 5) return "evidence size";
  if (new Set(ev.map(String)).size !== ev.length) return "duplicate ids";
  if (ev.some((x) => !ids.includes(String(x)))) return "unknown id";
  return null;
}
function score(a, exp, ids) {
  const bad = validate(a, ids);
  if (bad) return { total: 0, dec: 0, ev: 0, bad };
  const dec = a.decision === exp.decision ? 40 : 0;
  const sub = a.evidence.map(String);
  let ev = 0;
  for (const set of [exp.evidence, ...(exp.alternatives || [])]) {
    const m = sub.filter((x) => set.includes(x)).length;
    ev = Math.max(ev, (120 * m) / (sub.length + set.length));
  }
  return { total: dec + ev, dec, ev, bad: null };
}

const rows = [];
let sum = 0;
for (const c of cases) {
  const ids = c.documents.map((d) => String(d.id));
  const t0 = Date.now();
  let a, trace = null;
  try {
    const res = await fetch(`${base}/api/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ case_id: c.case_id, question: c.question, documents: c.documents }) });
    trace = await res.json();
    a = { decision: trace.decision, evidence: trace.evidence };
  } catch (e) {
    a = { error: String(e) };
  }
  const s = score(a, c.expected, ids);
  sum += s.total;
  rows.push({ case: c.case_id, expected: `${c.expected.decision} ${c.expected.evidence.join(",")}`, got: `${a.decision} ${(a.evidence || []).join(",")}`, score: Math.round(s.total * 10) / 10, invalid: s.bad, engine: trace?.engine, calls: trace?.calls, guardMutations: trace?.guardMutations, ms: Date.now() - t0, notes: trace?.notes });
  const r = rows[rows.length - 1];
  console.log(`${String(r.score).padStart(5)}  ${r.case.padEnd(32)} exp: ${r.expected.padEnd(34)} got: ${r.got}${r.invalid ? "  INVALID:" + r.invalid : ""}  [${r.engine} ${r.ms}ms]`);
  if (delay) await new Promise((r) => setTimeout(r, delay));
}
const avg = sum / Math.max(1, cases.length);
const muts = rows.reduce((a, r) => a + (r.guardMutations || 0), 0);
const decAcc = rows.filter((r, i) => r.got.startsWith(cases[i].expected.decision + " ")).length;
const times = rows.map((r) => r.ms).sort((a, b) => a - b);
const p95 = times.length ? times[Math.min(times.length - 1, Math.ceil(0.95 * times.length) - 1)] : 0;
const mismatches = rows.filter((r) => (r.notes || []).some((n) => String(n).startsWith("check mismatch"))).length;
const fallbacks = rows.filter((r) => !String(r.engine || "").startsWith("llm:"));
const firstErr = fallbacks.flatMap((r) => r.notes || []).find((n) => /llm failed|still invalid|llm retry/.test(String(n)));
const models = [...new Set(rows.map((r) => r.engine).filter((e) => String(e || "").startsWith("llm:")))];
const lowF1 = rows.filter((r) => r.score < 100).map((r) => r.case);
console.log(`\nCases: ${cases.length}   Average score: ${avg.toFixed(1)} / 100   Decisions right: ${decAcc}/${cases.length}   Invalid: ${rows.filter((r) => r.invalid).length}   Guardrail changes: ${muts}   Slowest 95%: ${p95} ms   Check mismatches: ${mismatches}`);
console.log(`Answered by the AI model: ${rows.length - fallbacks.length}/${rows.length}${models.length ? " (" + models.join(", ").replace(/llm:/g, "") + ")" : ""}   Rule-engine fallbacks: ${fallbacks.length}`);
if (fallbacks.length) {
  console.log(`WARNING: ${fallbacks.length} case(s) were NOT answered by the AI model, so this is not a real-model score.`);
  if (firstErr) console.log(`First model error: ${String(firstErr).slice(0, 300)}`);
}
if (lowF1.length) console.log(`Cases below full marks (send these at checkpoint 2): ${lowF1.join(", ")}`);
fs.mkdirSync(path.join(here, "..", "eval-results"), { recursive: true });
const out = path.join(here, "..", "eval-results", `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
fs.writeFileSync(out, JSON.stringify({ base, avg, rows }, null, 1));
console.log(`Saved ${out}`);
