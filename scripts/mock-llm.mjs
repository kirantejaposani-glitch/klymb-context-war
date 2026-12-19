#!/usr/bin/env node
/**
 * Fake OpenAI-compatible LLM for testing the pipeline without an API key.
 * It answers from the practice-case answer key, then breaks the answer on purpose
 * so the code guardrail and the repair / fallback paths get exercised.
 *   node scripts/mock-llm.mjs   (port 4000)
 * Then start the app with: LLM_PROVIDER=openai LLM_BASE_URL=http://localhost:4000 LLM_API_KEY=mock LLM_MODEL=<mode>
 * Modes (model name): mock-good, mock-v2, mock-messy, mock-bad-then-good, mock-429, mock-slow, mock-garbage
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cases = [...JSON.parse(fs.readFileSync(path.join(here, "..", "cases", "practice.json"), "utf8")), JSON.parse(fs.readFileSync(path.join(here, "..", "cases", "demo.json"), "utf8"))];
const seen = new Map(); // per-case call count, for bad-then-good

function findCase(prompt) {
  return cases.find((c) => prompt.includes(c.question) && c.documents.every((d) => prompt.includes(d.text)));
}

function answer(mode, c, n) {
  const exp = c.expected;
  const base = {
    target: c.question,
    records: exp.evidence.map((id) => ({ id, status: "active", superseded_by: null, note: "used" })),
    checks: [{ criterion: "mock", required: "-", found: "-", result: exp.decision === "eligible" ? "pass" : exp.decision === "ineligible" ? "fail" : "missing", ids: exp.evidence }],
    decision: exp.decision,
    evidence: exp.evidence,
    reason: "mock answer from the practice key",
  };
  if (mode === "mock-messy") {
    // reformatted ids, a duplicate, an unknown id, a superseded record the model itself flagged, and >5 ids
    const other = c.documents.find((d) => !exp.evidence.includes(d.id)).id;
    base.records.push({ id: other, status: "superseded", superseded_by: exp.evidence[0], note: "old" });
    base.evidence = [
      exp.evidence[0].replace(/^D(\d+)$/, (_, x) => `DOC-${x.padStart(2, "0")}`),
      ...exp.evidence.slice(1),
      exp.evidence[0],
      "D99",
      other,
      other,
    ];
    base.decision = { eligible: "Eligible", ineligible: "Not eligible", insufficient_info: "insufficient information" }[exp.decision];
    return "```json\n" + JSON.stringify(base) + "\n```";
  }
  if (mode === "mock-v2") {
    // Prompt-v2 guardrail traps: an extra record that only proves a PASSED rule, a retracted doc,
    // and a cited record labelled "amended" (partly changed) that must NOT be swapped away.
    const others = c.documents.filter((d) => !exp.evidence.includes(d.id)).map((d) => d.id);
    const [passRec, retracted, amendTarget] = others;
    const last = exp.evidence[exp.evidence.length - 1];
    const decisive = exp.decision === "ineligible" ? "fail" : exp.decision === "insufficient_info" ? "missing" : "pass";
    base.checks = [
      { criterion: "decisive", required: "-", found: "-", result: decisive, ids: exp.evidence },
      { criterion: "passed rule", required: "-", found: "-", result: "pass", ids: [passRec] },
    ];
    base.records = [
      ...exp.evidence.map((id) => ({ id, status: id === last ? "amended" : "active", superseded_by: id === last ? amendTarget : null, note: "" })),
      { id: retracted, status: "retracted", superseded_by: null, note: "withdrawn" },
      { id: passRec, status: "active", superseded_by: null, note: "" },
    ];
    base.evidence = exp.decision === "eligible" ? [...exp.evidence, retracted] : [...exp.evidence, passRec, retracted];
    return JSON.stringify(base);
  }
  if (mode === "mock-bad-then-good" && n === 1) return JSON.stringify({ ...base, decision: "maybe", evidence: [] });
  if (mode === "mock-garbage") return "I think the student is fine.";
  return JSON.stringify(base);
}

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", async () => {
      const j = JSON.parse(body || "{}");
      const mode = j.model || "mock-good";
      const prompt = (j.messages || []).map((m) => m.content).join("\n");
      if (mode === "mock-429") {
        res.writeHead(429, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "rate limited" }));
      }
      if (mode === "mock-slow") await new Promise((r) => setTimeout(r, 60000));
      const c = findCase(prompt);
      if (!c) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));
      }
      const n = (seen.get(c.case_id) || 0) + 1;
      seen.set(c.case_id, n);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: answer(mode, c, n) } }] }));
    });
  })
  .listen(4000, () => console.log("mock LLM on :4000"));
