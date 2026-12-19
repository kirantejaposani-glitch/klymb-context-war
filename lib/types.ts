export type Decision = "eligible" | "ineligible" | "insufficient_info";

export const DECISIONS: Decision[] = ["eligible", "ineligible", "insufficient_info"];

/** One input document after normalisation. `rawId` is the exact value the caller sent. */
export interface Doc {
  rawId: string | number;
  id: string; // String(rawId)
  text: string; // full text shown to the model, including any metadata fields
}

export interface NormalizedCase {
  caseId: string | number | null;
  question: string;
  docs: Doc[];
}

export type RecordStatus = "active" | "superseded" | "amended" | "retracted" | "draft" | "unofficial" | "irrelevant";

export interface RecordLabel {
  id: string;
  status: RecordStatus;
  superseded_by?: string | null;
  note?: string;
}

export interface Check {
  criterion: string;
  required: string;
  found: string;
  result: "pass" | "fail" | "missing" | "conflict";
  ids: string[];
}

export interface Analysis {
  decision: Decision;
  evidence: (string | number)[];
  reason: string;
  checks: Check[];
  records: RecordLabel[];
  engine: string; // which engine produced the answer
  calls: number; // LLM calls used
  guardMutations: number; // how many times the code guardrail changed the model's evidence (signal for prompt work)
  notes: string[]; // guardrail actions, fallbacks, errors
  ms: number;
}

export interface ApiAnswer {
  decision: Decision;
  evidence: (string | number)[];
}
