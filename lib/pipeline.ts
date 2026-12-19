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
