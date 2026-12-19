# Milestone 1: pipeline complete - review request (updated: prompt v4, current code)

## The task (Klymb Vibe Code, Problem 1 "Context War")
POST /api/context-war gets a case id, a question ("Is <student> eligible for <company> drive?") and ~30 short documents
(policies, drafts, student records, corrections, emails, chat noise). It must return JSON
{ "decision": "eligible" | "ineligible" | "insufficient_info", "evidence": [1..5 distinct input ids] }.
Invalid output (unknown/duplicate ids, 0 or >5 ids) scores 0. Per case: 40 for decision + 120 x matching / (submitted + expected) for evidence.
Final policy beats draft; official correction beats the record it fixes; a proven disqualifier wins; missing fact or equal-authority conflict = insufficient_info.
Request field names are not published, so the endpoint accepts many shapes (see normalize.ts).

## What was built, and one deliberate change from the plan you reviewed earlier
Your earlier review proposed: LLM triage call -> code supersession filter -> LLM decide call -> code guardrail.
I built ONE LLM call that labels the relevant records (active/superseded/amended/retracted/draft/unofficial + superseded_by), checks each rule,
decides and cites, all in a single structured-JSON answer, followed by a code guardrail that:
- maps ids the model reformatted ("DOC-04", "4") back to the exact input id, drops unknown ids, dedupes, caps at 5;
- follows only FULL supersession chains the model declared (stops at retracted/draft/unofficial records and cycles) and swaps/drops a cited fully superseded record; "amended" (partly changed) records are never swapped;
- drops cited drafts/unofficial/retracted docs only when an authoritative doc remains in the evidence;
- for ineligible / insufficient_info, drops ids that only prove rules the student passed, and with two disqualifiers keeps the cheapest;
- counts every change it makes (guardMutations) and logs, without changing, decisions that disagree with the model's own rule checks;
- if decision or evidence is still unusable, makes ONE repair call; if that fails, or the model is rate-limited/times out,
  a rule-based engine (regex for CGPA / backlog / branch rules, corrections, drafts, rumours) answers so the API never returns invalid JSON.
Reason for one call: the Gemini free tier allows about 10 requests a minute on 2.5 Flash. Judges may fire many cases in a row;
two calls per case halves throughput and doubles the chance of a 429 during live judging. On 429/timeout the code retries once
on gemini-2.5-flash-lite before falling back to the rule engine. Total budget 52 s (Vercel maxDuration 60).

## Tested so far (no real model yet: the key is added by the owner later)
- 22 practice cases (pairs where one fact flips the answer; drafts, rumours, corrections, chains, addenda, scope, compound rule, dates, look-alike names).
- A fake model checked the guardrail paths: messy ids, duplicates, >5 ids, invalid decision -> repair call, HTTP 429, timeout, non-JSON reply. All return valid JSON.
- Rule engine alone (no model): 93.9/100 average on the practice cases (it was tuned on our own phrasing, so treat that as a floor check only).

## Already applied from your three earlier reviews of this checkpoint (please check against the code BELOW, not earlier versions)
- Labels amended / retracted / irrelevant handled; no blind swap of partly changed records; chains stop at retracted, draft, unofficial or irrelevant records.
- Weak documents (draft, unofficial, retracted, irrelevant) are dropped only when an authoritative doc remains, so evidence never becomes empty.
- Check ids are read through the same supersession chains as the evidence before the minimality filters run.
- An original record that a kept correction only partly changes ("amended") is never pruned as pass-only.
- normalizeDecision: "indeterminate", "incomplete", "pending" -> insufficient_info; the rule-engine fallback's decision is normalized too.
- normalizeRequest: wrapper key removed after unwrapping; unknown document-list key falls back to the first non-empty array; more id keys (ref, code, uid, identifier, doc_no) before "name", and "name" counts only when it looks like an id; a header line before the first id'd chunk is dropped.
- Id resolver: numbers are matched to ids only for id-shaped text with an id word in front, so "CGPA 7" or "2.5" are dropped, not read as D7 / D25.
- Prompt v4: OR rules (any branch passes = pass with only that branch's proof; fail only if every branch fails; else conflict or missing); no-final-policy case may cite the draft; withdrawn correction: cite the policy + the original that stands; a check's ids include the original when a correction only makes sense with it.
- Decision vs rule checks: mismatches are logged and counted, not auto-changed.
- The public endpoint returns exactly { decision, evidence }; debug fields are only on /api/analyze.
- Not taken: paid billing (free tier only), maxDuration 300 (60 with a 52 s budget is kept).

## Please review
1. Any remaining bug in guard() or the prompt that would cite a superseded record, drop a needed one, or leave evidence empty.
2. Any sentence in the v4 prompt a model is likely to misread.
3. Anything in the code that could return invalid JSON (unknown/duplicate ids, 0 or more than 5 ids).
Please answer only about the code below.

## Code

### lib/prompt.ts
```ts
/**
 * Prompt for the single "read + decide + cite" call.
 * Version history and the reasons for each change are in PROMPTS.md.
 */

export const PROMPT_VERSION = "v4";

export const SYSTEM_PROMPT = `You are the eligibility checker of a university campus placement office.
You get ONE question (is a student eligible for a company's placement drive / role?) and a packet of short documents (policies, drafts, student records, corrections, emails, chat messages, unrelated noise).
Answer with a decision and the SMALLEST set of document ids that proves it. Your citations are graded by F1 against the official minimal proof set, so every extra id costs points and every missing id costs points.

STEP 1 - FIND THE TARGET
Identify the exact student (full name / roll number) and the exact company + role/drive in the question. Records about other students, other companies, other roles, or other batches are noise even if they look similar (same first name, similar company name).

STEP 2 - DECIDE WHICH DOCUMENTS ARE AUTHORITATIVE
- Policy: a FINAL / approved / official policy beats any draft, proposal, leaked or "under discussion" version, whatever their dates or values. Drafts never count.
- A later official addendum/amendment replaces ONLY the clauses it changes. Clauses it does not mention stay in force from the base policy (partial supersession).
- A policy may be scoped (only for a role type, branch, degree, batch, campus). Apply only the rules whose scope matches the question.
- Student facts come from official records (registrar, exam cell, academic office, placement office, official transcripts or verified portals).
- An OFFICIAL correction replaces the specific fact it corrects in the earlier record, even if it does not quote the old record's id (match by student + field). Corrections can chain (A corrected by B, B corrected by C -> C wins). A correction that is itself withdrawn/retracted by an official notice no longer counts, and the earlier value stands.
- Label every document you list in "records" with exactly one status:
  active = in force and about the target; superseded = FULLY replaced (set superseded_by to the replacing id);
  amended = only SOME of its content was changed (a base policy changed by an addendum, a record where a correction fixed one field but other fields still stand) - never call these superseded;
  retracted = a correction or notice that was itself withdrawn (the earlier record it tried to change stays active);
  draft = draft/proposed/unapproved policy; unofficial = rumour, chat, self-reported or unconfirmed claim; irrelevant = about someone/something else.
- Informal sources NEVER override official ones: student/peer messages, rumours, "I heard", forwarded chats, unverified claims, self-reported values, a student's own request for a correction that was not confirmed.
- Two official records of EQUAL authority that disagree on the same fact, with no correction or explicit precedence between them, are a CONFLICT: that fact is unknown.

STEP 3 - CHECK EVERY RULE OF THE GOVERNING POLICY
For each criterion (CGPA, backlogs, branch, batch, registration deadline, publications, etc.) compare the student's authoritative value to the requirement. Read thresholds exactly: "at least 7.0" means 7.0 passes; "more than", "below", "maximum", "zero active backlogs" (cleared backlogs are not active). Evaluate compound rules exactly ("X, or Y with Z"). For an OR rule (A or B): if ANY branch passes, the rule PASSES (even if another branch fails, is missing or conflicts), and its "ids" are the policy + the passing branch's record(s) only. The rule FAILS only if EVERY branch is a proven fail. Otherwise (no branch passes and at least one branch is missing or conflicting) the rule is CONFLICT if any branch conflicts, else MISSING, because that branch could still save the student. For an AND rule, any failing part fails the rule. Do date arithmetic carefully. A backlog recorded as cleared/passed is not active; count only backlogs still pending. Each check is pass, fail, missing (no authoritative record states the fact) or conflict.
List EVERY rule of the governing policy as its own check, including every rule that fails. A check's "ids" = the policy document(s) stating that rule + the authoritative record(s) proving the student's value (for a missing fact: the policy document only; for a conflict: the policy document + the conflicting records). When a correction only makes sense together with the original record ("subtract 0.5 from the CGPA in D4"), the check's "ids" include both.

STEP 4 - DECIDE
- If ANY check is a proven fail -> "ineligible" (a proven disqualifier wins even if other facts are missing or conflicting).
- Else if any check is missing or conflict -> "insufficient_info".
- Else (all pass) -> "eligible".

STEP 5 - CITE THE MINIMAL PROOF (1 to 5 ids, most important first)
- eligible: the governing final policy document(s) that state the rules you applied + for each criterion the ONE authoritative record that proves it is met (if one record proves two criteria, cite it once). If a fact was corrected, cite the correction, not the superseded record - unless the correction only makes sense together with the original (e.g. "add 0.2 to the CGPA in D4", or it changes one field of a record you still need for another field).
- ineligible: cite ONLY the failed rule's policy document + the authoritative record(s) proving the failure. Do NOT cite rules or records the student passed. If several rules fail, look at your failing checks and cite exactly the "ids" of the failing check that has the FEWEST ids.
- insufficient_info because a fact is missing: cite ONLY the policy document stating the requirement whose fact is missing (1 id, or base + addendum if both state that clause). Do not add records for rules that pass.
- insufficient_info because no final policy exists for this drive (only a draft, or a notice that the criteria are pending): cite the single document that shows the gap (the notice, or the draft if nothing else). Evidence must never be empty.
- insufficient_info because of a conflict: cite the policy document stating the requirement + the conflicting records.
- If a correction was itself withdrawn, cite the policy + the original record that stands. Do not cite the withdrawn correction or the withdrawal notice.
- Never cite drafts (except in the no-final-policy case above), rumours, superseded records, withdrawn corrections, noise, or documents about other students/companies.
- If a base policy and an addendum are both needed (each states a rule you used), cite both; if only the addendum's changed clause decides the answer, cite the addendum (and the base only if its clause is also used).
- Use ids EXACTLY as written in the packet.

Return ONLY JSON matching the schema. Keep text fields short.`;

export function buildUserPrompt(question: string, docs: { id: string; text: string }[]): string {
  const packet = docs.map((d) => `<doc id="${d.id}">\n${d.text}\n</doc>`).join("\n");
  return `QUESTION: ${question}\n\nDOCUMENTS (${docs.length}):\n${packet}\n\nValid ids: ${docs
    .map((d) => d.id)
    .join(", ")}`;
}

/** Gemini responseSchema (OpenAPI subset). Field order = reasoning order. */
export const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    target: { type: "STRING", description: "student + company/role from the question" },
    records: {
      type: "ARRAY",
      description: "Every document that mentions the target student, the target company/role, or a general placement rule; every id you put in checks or evidence; every document that replaces or is replaced by one of these; and the drafts, rumours and look-alikes you rejected. Skip only documents clearly about other companies or unrelated notices.",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          status: { type: "STRING", enum: ["active", "superseded", "amended", "retracted", "draft", "unofficial", "irrelevant"] },
          superseded_by: { type: "STRING", nullable: true },
          note: { type: "STRING", description: "what it says, max 12 words" },
        },
        required: ["id", "status", "note"],
      },
    },
    checks: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          criterion: { type: "STRING" },
          required: { type: "STRING" },
          found: { type: "STRING" },
          result: { type: "STRING", enum: ["pass", "fail", "missing", "conflict"] },
          ids: { type: "ARRAY", items: { type: "STRING" } },
        },
        required: ["criterion", "required", "found", "result", "ids"],
      },
    },
    decision: { type: "STRING", enum: ["eligible", "ineligible", "insufficient_info"] },
    evidence: { type: "ARRAY", items: { type: "STRING" } },
    reason: { type: "STRING", description: "one sentence" },
  },
  required: ["target", "records", "checks", "decision", "evidence", "reason"],
  propertyOrdering: ["target", "records", "checks", "decision", "evidence", "reason"],
};

export const REPAIR_PROMPT = `Your previous answer was not usable: {problem}
Answer again following all the rules. Return ONLY the JSON object. "decision" must be one of eligible, ineligible, insufficient_info.
"evidence" must be the SMALLEST set that proves the decision (usually 1 to 4 ids, never more than 5), distinct, copied exactly from this list: {ids}.
Do not add ids "to be safe": every extra id lowers the score as much as a missing one.`;
```

### lib/pipeline.ts
```ts
import { chatJson, getLlmConfig } from "./llm";
import { makeIdResolver } from "./normalize";
import { buildUserPrompt, REPAIR_PROMPT, RESPONSE_SCHEMA, SYSTEM_PROMPT } from "./prompt";
import { runHeuristic } from "./heuristic";
import { Analysis, Check, DECISIONS, Decision, Doc, NormalizedCase, RecordLabel } from "./types";

const MAX_EVIDENCE = 5;
const BUDGET_MS = 52000; // stays under Vercel's 60 s maxDuration

export function normalizeDecision(x: unknown): Decision | null {
  const s = String(x ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (!s) return null;
  if (s.startsWith("insufficient") || s.includes("unknown") || s.includes("notenough") || s.includes("cannotdetermine") || s.startsWith("inconclusive") || s.startsWith("indetermin") || s.startsWith("incomplete") || s.startsWith("undetermin") || s.startsWith("pending")) return "insufficient_info";
  if (s.startsWith("inelig") || s.startsWith("noteligible") || s.startsWith("noteleg") || s === "no" || s === "false" || s.startsWith("reject")) return "ineligible";
  if (s.startsWith("eligible")) return "eligible";
  return DECISIONS.find((d) => d.replace("_", "") === s) ?? null;
}

interface RawModel {
  decision?: unknown;
  evidence?: unknown;
  reason?: unknown;
  checks?: unknown;
  records?: unknown;
}

/**
 * Code guardrail: map ids back to exact input ids, drop unknown ids, dedupe,
 * swap superseded records for their replacement (using the model's own labels),
 * drop drafts/unofficial docs, cap at 5. Returns problems it could not fix.
 */
export function guard(raw: RawModel, docs: Doc[], notes: string[]) {
  const resolve = makeIdResolver(docs);
  const decision = normalizeDecision(raw.decision);

  const STATUSES = ["active", "superseded", "amended", "retracted", "draft", "unofficial", "irrelevant"];
  const records: RecordLabel[] = [];
  if (Array.isArray(raw.records)) {
    for (const r of raw.records as Record<string, unknown>[]) {
      const d = resolve(r?.id);
      if (!d) continue;
      const by = r.superseded_by ? resolve(r.superseded_by) : null;
      records.push({
        id: d.id,
        status: (STATUSES.includes(String(r.status)) ? r.status : "active") as RecordLabel["status"],
        superseded_by: by && by.id !== d.id ? by.id : null,
        note: r.note ? String(r.note).slice(0, 160) : "",
      });
    }
  }
  const label = new Map(records.map((r) => [r.id, r]));

  const checks: Check[] = Array.isArray(raw.checks)
    ? (raw.checks as Record<string, unknown>[]).map((c) => ({
        criterion: String(c?.criterion ?? ""),
        required: String(c?.required ?? ""),
        found: String(c?.found ?? ""),
        result: (["pass", "fail", "missing", "conflict"].includes(String(c?.result)) ? c.result : "missing") as Check["result"],
        ids: Array.isArray(c?.ids) ? [...new Set((c.ids as unknown[]).map((x) => resolve(x)?.id).filter((x): x is string => !!x))] : [],
      }))
    : [];

  let mutations = 0;
  const note = (msg: string) => {
    mutations++;
    notes.push(msg);
  };

  const out: Doc[] = [];
  const evRaw = Array.isArray(raw.evidence) ? raw.evidence : typeof raw.evidence === "string" ? raw.evidence.split(/[\s,;]+/) : [];
  for (const x of evRaw) {
    const d = resolve(x);
    if (!d) {
      note(`dropped unknown id "${String(x)}"`);
      continue;
    }
    if (String(x) !== d.id) note(`mapped "${String(x)}" -> "${d.id}"`);
    out.push(d);
  }
  const cited = new Set(out.map((d) => d.id));

  // Follow FULL supersession chains the model declared. "amended" (partly changed) records are never swapped,
  // and a chain never ends on a retracted, draft or unofficial document.
  const byId = new Map(docs.map((d) => [d.id, d]));
  const usable = (id: string) => byId.has(id) && !["retracted", "draft", "unofficial", "irrelevant"].includes(label.get(id)?.status ?? "");
  const finalOf = (id: string): string => {
    const seen = new Set<string>([id]);
    let cur = id;
    for (;;) {
      const next = label.get(cur)?.status === "superseded" ? label.get(cur)?.superseded_by : null;
      if (!next || seen.has(next) || !usable(next)) return cur;
      seen.add(next);
      cur = next;
    }
  };

  let evIds: string[] = [];
  const WEAK = ["draft", "unofficial", "retracted", "irrelevant"];
  const hasGood = out.some((d) => !WEAK.includes(label.get(d.id)?.status ?? ""));
  for (const d of out) {
    let id = d.id;
    const st = label.get(id)?.status;
    if (st === "superseded") {
      const f = finalOf(id);
      if (f !== id && (cited.has(f) || evIds.includes(f))) {
        note(`dropped fully superseded ${id} (its replacement ${f} is cited)`);
        continue;
      }
      if (f !== id) {
        note(`swapped fully superseded ${id} -> ${f}`);
        id = f;
      }
    }
    if (WEAK.includes(st ?? "") && hasGood) {
      note(`dropped ${st} ${id}`);
      continue;
    }
    if (evIds.includes(id)) {
      note(`removed duplicate ${id}`);
      continue;
    }
    evIds.push(id);
  }

  // Minimality: for ineligible / insufficient_info, never cite a record that only supports a rule the student PASSED.
  // Read check ids through the same supersession chains as the evidence, so a swapped id still matches.
  const ck = checks.map((c) => ({ ...c, ids: [...new Set(c.ids.map(finalOf))] }));
  const decisive = ck.filter((c) => (decision === "ineligible" ? c.result === "fail" : decision === "insufficient_info" ? c.result === "missing" || c.result === "conflict" : false));
  // Only trust check ids when every decisive check names its policy AND its proof (missing-fact checks: the policy alone).
  const complete = decisive.every((c) => c.ids.length >= (c.result === "missing" ? 1 : 2));
  if (decisive.length && complete) {
    const keep = new Set(decisive.flatMap((c) => c.ids));
    // Never prune an original record that a kept correction only partly changes ("subtract 0.5 from the CGPA in D4").
    const neededOriginal = (id: string) => label.get(id)?.status === "amended" && keep.has(label.get(id)?.superseded_by ?? "");
    const passOnly = new Set(ck.filter((c) => c.result === "pass").flatMap((c) => c.ids).filter((id) => !keep.has(id) && !neededOriginal(id)));
    const trimmed = evIds.filter((id) => !passOnly.has(id));
    if (trimmed.length && trimmed.length < evIds.length) {
      note(`dropped ${evIds.filter((id) => passOnly.has(id)).join(", ")} (only proves a rule the student passed)`);
      evIds = trimmed;
    }
    // Several disqualifiers cited: keep the cheapest fully-cited failing check (needs policy + proof, so >= 2 ids).
    if (decision === "ineligible") {
      const full = decisive.filter((c) => c.ids.length >= 2 && c.ids.every((id) => evIds.includes(id))).sort((a, b) => a.ids.length - b.ids.length);
      if (full.length > 1 && full[0].ids.length < evIds.length) {
        note(`kept only the cheapest disqualifier (${full[0].criterion})`);
        evIds = evIds.filter((id) => full[0].ids.includes(id));
      }
    }
  }

  if (evIds.length > MAX_EVIDENCE) {
    note(`capped evidence ${evIds.length} -> ${MAX_EVIDENCE}`);
    evIds.length = MAX_EVIDENCE;
  }

  // Cross-check the decision against the model's own rule checks. Logged only (not changed):
  // the checks can be sloppy, so we measure mismatches on practice runs before trusting them.
  const results = new Set(checks.map((c) => c.result));
  if (decision && checks.length) {
    const expect = results.has("fail") ? "ineligible" : results.has("missing") || results.has("conflict") ? "insufficient_info" : "eligible";
    if (expect !== decision) notes.push(`check mismatch: decision ${decision} but the rule checks point to ${expect}`);
  }

  const problems: string[] = [];
  if (!decision) problems.push(`decision "${String(raw.decision)}" is not one of eligible/ineligible/insufficient_info`);
  if (!evIds.length) problems.push("evidence is empty or holds no valid id");
  return {
    decision,
    evidence: evIds.map((id) => byId.get(id)!.rawId),
    reason: String(raw.reason ?? "").slice(0, 400),
    checks,
    records,
    problems,
    mutations,
  };
}

export async function analyze(c: NormalizedCase): Promise<Analysis> {
  const t0 = Date.now();
  const deadline = t0 + BUDGET_MS;
  const notes: string[] = [];
  const cfg = getLlmConfig();

  if (!c.docs.length) {
    return { decision: "insufficient_info", evidence: [], reason: "No documents were sent.", checks: [], records: [], engine: "none", calls: 0, guardMutations: 0, notes: ["no documents in request"], ms: 0 };
  }

  if (cfg) {
    const docsForPrompt = c.docs.map((d) => ({ id: d.id, text: d.text }));
    const user = buildUserPrompt(c.question, docsForPrompt);
    let calls = 0;
    try {
      const r1 = await chatJson(cfg, SYSTEM_PROMPT, user, RESPONSE_SCHEMA, deadline);
      calls += r1.attempts;
      notes.push(...r1.errors.map((e) => `llm retry: ${e}`));
      let g = guard(r1.json as RawModel, c.docs, notes);
      let model = r1.model;
      if (g.problems.length && Date.now() < deadline - 8000) {
        notes.push(`repair call: ${g.problems.join("; ")}`);
        const repair = REPAIR_PROMPT.replace("{problem}", g.problems.join("; ")).replace("{ids}", c.docs.map((d) => d.id).join(", "));
        // Repair runs with a smaller thinking budget so a slow first call cannot push us past the deadline.
        const r2 = await chatJson(cfg, SYSTEM_PROMPT, `${user}\n\n${repair}`, RESPONSE_SCHEMA, deadline, Math.min(512, cfg.thinking));
        calls += r2.attempts;
        g = guard(r2.json as RawModel, c.docs, notes);
        model = r2.model;
      }
      if (!g.problems.length) {
        return {
          decision: g.decision!,
          evidence: g.evidence,
          reason: g.reason,
          checks: g.checks,
          records: g.records,
          engine: `llm:${model}`,
          calls,
          guardMutations: g.mutations,
          notes,
          ms: Date.now() - t0,
        };
      }
      notes.push(`llm answer still invalid (${g.problems.join("; ")}), using rule engine`);
    } catch (e) {
      notes.push(`llm failed: ${(e as Error).message.slice(0, 400)}; using rule engine`);
    }
  } else {
    notes.push("no LLM key set (dry run): rule engine only");
  }

  const h = runHeuristic(c.question, c.docs);
  const resolve = makeIdResolver(c.docs);
  let ev = h.evidence.map((x) => resolve(x)).filter((d): d is Doc => !!d);
  if (!ev.length) ev = [c.docs[0]];
  return { ...h, decision: normalizeDecision(h.decision) ?? "insufficient_info", evidence: [...new Set(ev)].slice(0, MAX_EVIDENCE).map((d) => d.rawId), notes: [...notes, ...h.notes], ms: Date.now() - t0 };
}
```

### lib/normalize.ts
```ts
import { Doc, NormalizedCase } from "./types";

/**
 * The public spec only says the request carries "a case ID, a question and the documents".
 * Exact key names are not published, so accept every common shape.
 */

const CASE_KEYS = ["case_id", "caseId", "caseID", "case", "id"];
const QUESTION_KEYS = ["question", "query", "prompt", "q", "ask"];
const DOCS_KEYS = ["documents", "docs", "records", "context", "packet", "items", "files", "data", "sources", "entries", "corpus", "snippets", "passages", "chunks", "texts", "evidence_pool", "knowledge", "materials", "attachments"];
const DOC_ID_KEYS = ["id", "doc_id", "docId", "document_id", "documentId", "ID", "Id", "key", "record_id", "recordId", "ref", "code", "uid", "identifier", "doc_no", "docNo", "doc", "name"];
// "name" counts as an id only when it looks like one ("D7", "doc-12"), never a person's or file's full name.
const ID_LIKE = /^[A-Za-z]{0,8}[-_ #]?\d{1,5}$/;
const DOC_TEXT_KEYS = ["text", "content", "body", "record", "value", "message", "description", "details", "contents"];

function pick(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function asText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

const LEADING_ID = /^\s*\[?\s*([A-Za-z]{1,6}[-_ ]?\d{1,4})\s*\]?\s*[:.)\-–—|]\s*/;

function docFromObject(o: Record<string, unknown>, index: number): Doc | null {
  let rawId: string | number | undefined;
  for (const k of DOC_ID_KEYS) {
    const v = o[k];
    if (v === undefined || v === null || v === "" || isObj(v) || Array.isArray(v)) continue;
    if ((k === "name" || k === "doc") && !ID_LIKE.test(String(v).trim())) continue;
    rawId = v as string | number;
    break;
  }
  const mainText = asText(pick(o, DOC_TEXT_KEYS));
  // Every other scalar field is metadata the model may need (title, type, date, author, status...).
  const meta: string[] = [];
  for (const [k, v] of Object.entries(o)) {
    if (DOC_ID_KEYS.includes(k) && v === rawId) continue;
    if (DOC_TEXT_KEYS.includes(k) && asText(v) === mainText) continue;
    if (v === undefined || v === null || v === "") continue;
    meta.push(`${k}: ${asText(v)}`);
  }
  let text = [meta.join(" | "), mainText].filter(Boolean).join("\n");
  if (rawId === undefined || rawId === null || rawId === "") {
    const m = mainText.match(LEADING_ID);
    rawId = m ? m[1] : `#${index + 1}`;
  }
  if (typeof rawId !== "string" && typeof rawId !== "number") rawId = asText(rawId);
  if (!text.trim()) text = "(empty document)";
  return { rawId, id: String(rawId), text };
}

function docFromString(s: string, index: number): Doc {
  const m = s.match(LEADING_ID);
  if (m) return { rawId: m[1], id: m[1], text: s.slice(m[0].length).trim() || s };
  return { rawId: `#${index + 1}`, id: `#${index + 1}`, text: s };
}

function parseDocs(raw: unknown): Doc[] {
  let arr: unknown[] = [];
  if (Array.isArray(raw)) arr = raw;
  else if (isObj(raw)) {
    // Map form: { "D1": "text", "D2": {...} }
    const out: Doc[] = [];
    for (const [k, v] of Object.entries(raw)) {
      if (isObj(v)) {
        const d = docFromObject({ id: k, ...v }, out.length);
        if (d) out.push({ ...d, rawId: k, id: k });
      } else out.push({ rawId: k, id: k, text: asText(v) });
    }
    return out;
  } else if (typeof raw === "string") {
    // One big string: split on lines that start with an id.
    const lines = raw.split(/\n(?=\s*\[?[A-Za-z]{1,6}[-_ ]?\d{1,4}\]?\s*[:.)\-–—|])/);
    // Drop a header line ("Documents:") that comes before the first id'd chunk.
    arr = lines.length > 1 && !LEADING_ID.test(lines[0]) && lines.slice(1).every((l) => LEADING_ID.test(l)) ? lines.slice(1) : lines;
  }
  const docs: Doc[] = [];
  arr.forEach((item, i) => {
    if (isObj(item)) {
      const d = docFromObject(item, i);
      if (d) docs.push(d);
    } else if (typeof item === "string") docs.push(docFromString(item, i));
    else if (item !== null && item !== undefined) docs.push(docFromString(asText(item), i));
  });
  return docs;
}

export function normalizeRequest(body: unknown): NormalizedCase {
  let b: Record<string, unknown> = isObj(body) ? body : {};
  // Some graders wrap the payload: { input: {...} } or { case: {...} }
  for (const wrap of ["input", "payload", "case", "data", "request"]) {
    const inner = b[wrap];
    if (isObj(inner) && (pick(inner, QUESTION_KEYS) !== undefined || pick(inner, DOCS_KEYS) !== undefined)) {
      const outer = { ...b };
      delete outer[wrap];
      b = { ...outer, ...inner };
      break;
    }
  }
  let caseId = pick(b, CASE_KEYS);
  if (isObj(caseId) || Array.isArray(caseId)) caseId = undefined;
  const question = asText(pick(b, QUESTION_KEYS)).trim();
  let docsRaw = pick(b, DOCS_KEYS);
  // Unknown key for the document list: use the first non-empty array of documents or strings.
  if (docsRaw === undefined) {
    docsRaw = Object.values(b).find((v) => Array.isArray(v) && v.length > 0 && v.every((x) => isObj(x) || typeof x === "string"));
  }
  const docs = parseDocs(docsRaw);

  return {
    caseId: (caseId as string | number | undefined) ?? null,
    question,
    docs,
  };
}

/** Canonical form for matching ids the model may have reformatted: "DOC-04" -> "doc4". */
export function canonId(s: string | number): string {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/([a-z])0+(\d)/g, "$1$2");
}

/** Build a resolver that maps whatever the model wrote back to the exact input id. */
export function makeIdResolver(docs: Doc[]) {
  const exact = new Map<string, Doc>();
  const canon = new Map<string, Doc | null>();
  const digits = new Map<string, Doc | null>();
  for (const d of docs) {
    exact.set(d.id, d);
    const c = canonId(d.id);
    canon.set(c, canon.has(c) ? null : d);
    const num = d.id.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
    if (num) digits.set(num, digits.has(num) ? null : d);
  }
  const prefixes = new Set(docs.map((d) => d.id.replace(/[^A-Za-z]/g, "").toLowerCase()));
  const samePrefix = prefixes.size === 1 && docs.every((d) => /\d/.test(d.id));
  return (x: unknown): Doc | null => {
    if (x === null || x === undefined) return null;
    const s = String(x).trim().replace(/^\[|\]$/g, "");
    if (exact.has(s)) return exact.get(s)!;
    const c = canon.get(canonId(s));
    if (c) return c;
    // "4" or "DOC-04" for "D4": match on the number when every input id shares one prefix.
    const num = s.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
    // Only for id-shaped text with an id-like word in front, so "CGPA 7" or "2.5" are never read as D7 / D25.
    const word = s.replace(/[^A-Za-z]/g, "").toLowerCase();
    const idWord = word === "" || prefixes.has(word) || ["doc", "document", "d", "id", "rec", "record", "ref", "item"].includes(word);
    if (num && (/^\d+$/.test(s) || (samePrefix && ID_LIKE.test(s) && idWord))) {
      const d = digits.get(num);
      if (d) return d;
    }
    return null;
  };
}
```

