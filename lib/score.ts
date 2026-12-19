/** Official per-case score: 40 for the decision + up to 60 for evidence (120 x matching / (submitted + expected)). */
export interface Expected {
  decision: string;
  evidence: string[];
  alternatives?: string[][];
}

export function validate(answer: { decision?: unknown; evidence?: unknown }, docIds: string[]): string | null {
  if (!["eligible", "ineligible", "insufficient_info"].includes(String(answer?.decision))) return "bad decision";
  const ev = answer?.evidence;
  if (!Array.isArray(ev) || ev.length < 1 || ev.length > 5) return "evidence must hold 1-5 ids";
  const s = ev.map(String);
  if (new Set(s).size !== s.length) return "duplicate ids";
  const known = new Set(docIds.map(String));
  if (s.some((x) => !known.has(x))) return "unknown id";
  return null;
}

export function scoreCase(answer: { decision?: unknown; evidence?: unknown }, exp: Expected, docIds: string[]) {
  const invalid = validate(answer, docIds);
  if (invalid) return { total: 0, decisionPts: 0, evidencePts: 0, invalid };
  const decisionPts = answer.decision === exp.decision ? 40 : 0;
  const sub = (answer.evidence as unknown[]).map(String);
  let evidencePts = 0;
  for (const set of [exp.evidence, ...(exp.alternatives ?? [])]) {
    const match = sub.filter((x) => set.includes(x)).length;
    evidencePts = Math.max(evidencePts, (120 * match) / (sub.length + set.length));
  }
  evidencePts = Math.round(evidencePts * 10) / 10;
  return { total: decisionPts + evidencePts, decisionPts, evidencePts, invalid: null as string | null };
}
