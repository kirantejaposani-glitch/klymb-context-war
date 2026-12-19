# Milestone 2: practice-case failures - review request

Live run on the deployed app (prompt v4, gemini-flash-lite-latest): 94.2/100, 21/23 decisions right, 0 invalid. These are the cases that lost points. For each: the question, the documents that matter (all other documents in the packet are noise about other students/companies), the expected answer and what the app returned.

Please diagnose each miss (over-citing, wrong reading of a conflict, date handling) and suggest the smallest prompt change that fixes it without breaking ineligible or insufficient_info cases. The current prompt is at the end.

## pc04-correction-down
Question: Can Rohan Mehta sit for the Vertex Cloud drive?

Expected: ineligible ['D23', 'D27']

App returned: ineligible ['D23', 'D12', 'D27']  (answered by: model)

Relevant documents:
- D2: Exam Cell record - Rohan Nair (Roll 21229), B.Tech CSE: CGPA 6.2, 3 active backlogs.
- D3: Exam Cell record - Rohan Khan (Roll 21184), B.Tech CSE: CGPA 5.9, 3 active backlogs.
- D12: Registrar transcript - Rohan Mehta (Roll 21233), B.Tech IT: cumulative CGPA 7.3.
- D14: Email from Rohan Mehta: requesting a bonafide certificate for a bank loan.
- D17: Exam Cell backlog register - Rohan Mehta: zero active backlogs.
- D23: Placement Office - FINAL eligibility policy for the Vertex Cloud campus drive (approved by the Placement Committee): students need a CGPA of at least 7.0 and zero active backlogs.
- D27: Official correction from the Exam Cell: a data-entry error was found; Rohan Mehta's cumulative CGPA should read 6.9, not 7.3.

## pc07-conflict
Question: Is Meghna Das eligible for the Orion Health placement drive?

Expected: insufficient_info ['D16', 'D5', 'D8']

App returned: ineligible ['D16', 'D8']  (answered by: model)

Relevant documents:
- D5: Registrar transcript - Meghna Das (Roll 21611), B.Tech EEE: cumulative CGPA 7.4.
- D8: Academic Office semester sheet (official) - Meghna Das (Roll 21611): cumulative CGPA 6.7.
- D10: Exam Cell record - Meghna Verma (Roll 21690), B.Tech IT: CGPA 8.4, 2 active backlogs.
- D15: Email from Meghna Das: requesting a bonafide certificate for a bank loan.
- D16: Placement Office - FINAL eligibility policy for the Orion Health campus drive (approved by the Placement Committee): students need a CGPA of at least 7.0 and zero active backlogs.
- D17: Exam Cell backlog register - Meghna Das: no active backlogs.
- D25: Placement portal: Meghna Das has uploaded a resume for the Quanta Retail drive.
- D28: Placement portal: Meghna Das has uploaded a resume for the Brightpath Systems drive.
- D30: Exam Cell record - Meghna Joshi (Roll 21778), B.Tech Mechanical: CGPA 5.9, 2 active backlogs.

## pc18-deadline
Question: Is Nisha Kapoor eligible for the Stratos Air placement drive?

Expected: ineligible ['D26', 'D22']

App returned: eligible ['D26', 'D5']  (answered by: rule engine (model timed out))

Relevant documents:
- D1: WhatsApp (batch group) - Nisha Kapoor: the portal was down, I'm sure they'll accept late entries.
- D4: Exam Cell record - Nisha Verma (Roll 21901), B.Tech CSE: CGPA 8.4, 3 active backlogs.
- D5: Registrar transcript - Nisha Kapoor (Roll 21677), B.Tech CSE: cumulative CGPA 8.0, no active backlogs.
- D8: Exam Cell record - Nisha Joshi (Roll 21427), B.Tech IT: CGPA 6.2, 2 active backlogs.
- D11: Email from Nisha Kapoor: requesting a bonafide certificate for a bank loan.
- D15: Placement portal: Nisha Kapoor has uploaded a resume for the Helix Motors drive.
- D22: Placement portal log (official) - Nisha Kapoor registered for the Stratos Air drive on 12 August 2026, 09:40.
- D25: Exam Cell record - Nisha Reddy (Roll 21710), B.Tech Civil: CGPA 5.9, 3 active backlogs.
- D26: Placement Office - FINAL eligibility policy for the Stratos Air drive: CGPA of at least 7.0, zero active backlogs, and registration on the placement portal on or before 10 August 2026.

## Current prompt (lib/prompt.ts)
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
