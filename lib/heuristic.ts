/**
 * Rule-based engine. Used (a) when no LLM key is set (DRY_RUN), and (b) as the last-resort
 * fallback when the LLM is rate-limited or times out, so the endpoint never returns an invalid answer.
 * It only understands common phrasings (CGPA cut-offs, active backlogs, branch lists, corrections);
 * the LLM path is the real engine.
 */
import { Analysis, Check, Decision, Doc, RecordLabel } from "./types";

const NUM_WORDS: Record<string, number> = { zero: 0, no: 0, none: 0, one: 1, two: 2, three: 3, four: 4, five: 5 };
const toNum = (s: string) => (s.toLowerCase() in NUM_WORDS ? NUM_WORDS[s.toLowerCase()] : Number(s));

const DRAFT = /\b(draft|proposed|proposal|tentative|under discussion|not (yet )?final|pending approval|leaked|for review)\b/i;
const FINAL = /\b(final|approved|official|ratified|effective|notified)\b/i;
const INFORMAL = /\b(heard|rumou?r|whatsapp|group chat|apparently|someone said|i think|forwarded|unverified|self[- ]reported|senior told|my friend|not confirmed|request(s|ed)? (a )?correction)\b/i;
const CORRECTION = /\b(correction|corrected|erratum|revised|amended|rectified|should read|updated record)\b/i;
const FIRST_PERSON = /\b(my|I'm|I am|I have|me)\b/;
const RETRACT = /\b(withdrawn|retracted|issued in error|cancel(l)?ed|disregard|void)\b/i;

interface Target {
  name: string;
  tokens: string[];
  company: string;
}

function parseTarget(q: string): Target {
  const m =
    q.match(/\b(?:[Ii]s|[Cc]an|[Dd]oes|[Ww]hether|[Cc]heck if)\s+([A-Z][a-zA-Z.'-]+(?:\s+[A-Z][a-zA-Z.'-]+){0,3})\s+(?:eligible|qualif|allowed|able|meet|apply|sit)/) ||
    q.match(/\b(?:student|candidate)\s+([A-Z][a-zA-Z.'-]+(?:\s+[A-Z][a-zA-Z.'-]+){0,3})/);
  const name = m ? m[1].trim() : "";
  const c = q.match(/\bfor\s+(?:the\s+)?([A-Z][\w&.-]*(?:\s+[A-Z][\w&.-]*){0,3})/);
  return { name, tokens: name.toLowerCase().split(/\s+/).filter(Boolean), company: c ? c[1].trim() : "" };
}

function mentionsTarget(text: string, t: Target): boolean {
  if (!t.name) return false;
  const low = text.toLowerCase();
  if (low.includes(t.name.toLowerCase())) return true;
  // First name alone counts only when no other surname follows it.
  if (t.tokens.length > 1) {
    const first = t.tokens[0];
    const re = new RegExp(`\\b${first}\\b(?!\\s+[a-z]+\\b)`, "i");
    const reOther = new RegExp(`\\b${first}\\s+([A-Z][a-z]+)`);
    const other = text.match(reOther);
    if (other && other[1].toLowerCase() !== t.tokens[1]) return false;
    return re.test(text) && !other;
  }
  return false;
}

function mentionsCompany(text: string, t: Target): boolean {
  if (!t.company) return false;
  const first = t.company.split(/\s+/)[0].toLowerCase();
  return text.toLowerCase().includes(first);
}

interface Rules {
  cgpaMin?: { v: number; id: string };
  backlogMax?: { v: number; id: string };
  branches?: { v: string[]; id: string };
}

function readRules(text: string, id: string, r: Rules) {
  let m = text.match(/CGPA[^.\d]{0,40}?(?:at least|>=|≥|minimum(?: of)?|not less than|of)\s*(\d+(?:\.\d+)?)/i) ||
    text.match(/(?:minimum|min\.?)\s+CGPA\s*(?:of|:)?\s*(\d+(?:\.\d+)?)/i);
  if (m) r.cgpaMin = { v: Number(m[1]), id };
  if (/\b(zero|no)\s+active\s+backlogs?\b/i.test(text)) r.backlogMax = { v: 0, id };
  m = text.match(/(?:at most|maximum(?: of)?|up to|no more than|max\.?)\s*(\d+|one|two|three)\s+active\s+backlogs?/i);
  if (m) r.backlogMax = { v: toNum(m[1]), id };
  m = text.match(/(?:open only to|only to|only for|open to|restricted to|only)\s+(?:students (?:of|from)\s+)?((?:[A-Z]{2,5}|Computer Science|Electronics|Electrical|Mechanical|Civil)(?:\s*(?:,|and|or|\/)\s*(?:[A-Z]{2,5}|Computer Science|Electronics|Electrical|Mechanical|Civil))*)/);
  if (m) r.branches = { v: m[1].split(/\s*(?:,|and|or|\/)\s*/).map((s) => s.trim().toLowerCase()), id };
}

interface Fact {
  v: number | string;
  id: string;
  correction: boolean;
}

function readFacts(text: string, id: string, correction: boolean, out: Record<string, Fact[]>) {
  const add = (k: string, v: number | string) => (out[k] ||= []).push({ v, id, correction });
  let m = correction
    ? text.match(/CGPA[^.\d]{0,60}?(?:should read|is|to|now|corrected to|revised to|=|:)\s*(\d+(?:\.\d+)?)(?![\s\S]*?(?:should read|corrected to|revised to)\s*\d)/i) ||
      text.match(/CGPA[^\d]{0,40}(\d+(?:\.\d+)?)/i)
    : text.match(/CGPA[^\d]{0,40}(\d+(?:\.\d+)?)/i);
  if (correction) {
    const fix = text.match(/(?:should read|corrected to|revised to|updated to|is actually)\s*(\d+(?:\.\d+)?)/i);
    if (fix) m = fix;
  }
  if (m) add("cgpa", Number(m[1]));
  if (/\b(no|zero|0)\s+active\s+backlogs?\b|\bno backlogs?\b|\ball backlogs? (?:are )?cleared\b/i.test(text)) add("backlogs", 0);
  else {
    const b = text.match(/\b(\d+|one|two|three|four)\s+active\s+backlogs?\b/i);
    if (b) add("backlogs", toNum(b[1]));
  }
  const br =
    text.match(/\b(?:branch|department|programme|program)\s*(?::|is|-)?\s*(?:B\.?Tech\s+)?(?:in\s+)?([A-Z]{2,5}|Computer Science|Electronics|Electrical|Mechanical|Civil)\b/) ||
    text.match(/\bB\.?\s?Tech\.?\s+(?:in\s+)?([A-Z]{2,5}|Computer Science|Electronics|Electrical|Mechanical|Civil)\b/);
  if (br) add("branch", br[1].toLowerCase());
}

export function runHeuristic(question: string, docs: Doc[]): Analysis {
  const t0 = Date.now();
  const t = parseTarget(question);
  const labels: RecordLabel[] = [];
  const rules: Rules = {};
  const rawFacts: Record<string, Fact[]> = {};
  const retracted = new Set<string>();

  // Pass 1: retractions that name a document id.
  for (const d of docs) {
    if (RETRACT.test(d.text) && !INFORMAL.test(d.text)) {
      for (const o of docs) if (o.id !== d.id && new RegExp(`\\b${o.id.replace(/[^\w-]/g, "")}\\b`).test(d.text)) retracted.add(o.id);
      // No id named, but "the correction for <student>" is withdrawn: cancel that student's corrections.
      if (/correction/i.test(d.text) && mentionsTarget(d.text, t))
        for (const o of docs) if (o.id !== d.id && mentionsTarget(o.text, t) && CORRECTION.test(o.text) && !RETRACT.test(o.text)) retracted.add(o.id);
    }
  }

  const policies: Doc[] = [];
  for (const d of docs) {
    const isPolicy = /\b(eligib|criteria|cut-?off|require|must have|minimum|need|policy|at least)/i.test(d.text) && mentionsCompany(d.text, t) && !mentionsTarget(d.text, t);
    if (isPolicy) {
      if (INFORMAL.test(d.text)) labels.push({ id: d.id, status: "unofficial", note: "informal claim about policy" });
      else if (DRAFT.test(d.text) && !/\bsupersedes?\b.*\bdraft\b/i.test(d.text)) labels.push({ id: d.id, status: "draft", note: "draft policy" });
      else policies.push(d);
      continue;
    }
    if (!mentionsTarget(d.text, t)) continue;
    if (INFORMAL.test(d.text) || FIRST_PERSON.test(d.text)) {
      labels.push({ id: d.id, status: "unofficial", note: "informal or self-reported" });
      continue;
    }
    if (retracted.has(d.id)) {
      labels.push({ id: d.id, status: "superseded", note: "withdrawn" });
      continue;
    }
    if (RETRACT.test(d.text)) {
      labels.push({ id: d.id, status: "active", note: "retraction notice" });
      continue;
    }
    readFacts(d.text, d.id, CORRECTION.test(d.text), rawFacts);
  }
  // Final policies first, then addenda override clause by clause (document order).
  policies.sort((a, b) => Number(/addendum|amendment/i.test(a.text)) - Number(/addendum|amendment/i.test(b.text)));
  for (const p of policies) readRules(p.text, p.id, rules);

  // Resolve facts: corrections win; equal-authority disagreement = conflict.
  const facts: Record<string, { v?: number | string; ids: string[]; conflict?: boolean }> = {};
  for (const [k, list] of Object.entries(rawFacts)) {
    const corr = list.filter((f) => f.correction);
    if (corr.length) {
      const last = corr[corr.length - 1];
      facts[k] = { v: last.v, ids: [last.id] };
      for (const f of list) if (f.id !== last.id) labels.push({ id: f.id, status: "superseded", superseded_by: last.id, note: `${k} corrected` });
      continue;
    }
    const vals = new Set(list.map((f) => String(f.v)));
    if (vals.size > 1) facts[k] = { ids: list.map((f) => f.id), conflict: true };
    else facts[k] = { v: list[0].v, ids: [list[0].id] };
  }

  const checks: Check[] = [];
  const chk = (criterion: string, required: string, ruleId: string, f: (typeof facts)[string] | undefined, pass: (v: number | string) => boolean) => {
    if (!f) return checks.push({ criterion, required, found: "no record", result: "missing", ids: [ruleId] });
    if (f.conflict) return checks.push({ criterion, required, found: "conflicting records", result: "conflict", ids: [ruleId, ...f.ids] });
    checks.push({ criterion, required, found: String(f.v), result: pass(f.v!) ? "pass" : "fail", ids: [ruleId, ...f.ids] });
  };
  if (rules.cgpaMin) chk("CGPA", `>= ${rules.cgpaMin.v}`, rules.cgpaMin.id, facts.cgpa, (v) => Number(v) >= rules.cgpaMin!.v);
  if (rules.backlogMax) chk("Active backlogs", `<= ${rules.backlogMax.v}`, rules.backlogMax.id, facts.backlogs, (v) => Number(v) <= rules.backlogMax!.v);
  if (rules.branches) chk("Branch", rules.branches.v.join("/"), rules.branches.id, facts.branch, (v) => rules.branches!.v.some((b) => String(v).includes(b) || b.includes(String(v))));

  let decision: Decision;
  let evidence: string[];
  const fails = checks.filter((c) => c.result === "fail").sort((a, b) => a.ids.length - b.ids.length);
  const unknown = checks.filter((c) => c.result === "missing" || c.result === "conflict");
  if (fails.length) {
    decision = "ineligible";
    evidence = fails[0].ids;
  } else if (unknown.length || !checks.length) {
    decision = "insufficient_info";
    evidence = unknown.length ? unknown.sort((a, b) => a.ids.length - b.ids.length)[0].ids : policies.slice(0, 1).map((p) => p.id);
  } else {
    decision = "eligible";
    evidence = checks.flatMap((c) => c.ids);
  }
  evidence = [...new Set(evidence)];
  for (const id of evidence) if (!labels.some((l) => l.id === id)) labels.push({ id, status: "active", note: "used" });

  return {
    decision,
    evidence,
    reason: checks.length ? checks.map((c) => `${c.criterion}: ${c.found} (${c.result})`).join("; ") : "No rules recognised.",
    checks,
    records: labels,
    engine: "rules",
    calls: 0,
    guardMutations: 0,
    notes: [],
    ms: Date.now() - t0,
  };
}
