# PROMPTS.md: AI-usage log

How AI was used to build this entry, what each prompt version changed and why, and how it scored.
Tools: **Claude** (build, prompts, practice cases), **Gemini** (second-model design reviews at fixed checkpoints).

## 1. Design review with Gemini (18 Dec, before any code)

We first planned "code parses the policy and decides". Gemini's review said the weakest point was deciding in pure code: compound rules ("CGPA ≥ 7.5, or ≥ 7.0 with a paper"), scoped exceptions and date maths would break on hidden cases. It proposed: model triage, code filter, model decide, code guardrail, plus concrete citation rules. What we kept from that review:

- The model makes the final call; code only guards the output.
- Citation rules per decision type (ineligible: only the failed rule + its proof; never cite rules the student passed; cite the correction, not the record it replaced).
- Edge cases to test: partial addendum, implicit correction with no id, multi-hop correction chain, scoped policy, reformatted ids.
- Guardrail: exact ids, dedupe, cap at 5, at least 1, one repair call; 2 model calls at most; `maxDuration = 60`.
- UI: a context diff with cited / active-but-unused / superseded groups.

## 2. Our change: one model call instead of two

The free Gemini tier allows about 10 requests per minute on 2.5 Flash. Judges may send many cases in a row, so a two-call pipeline halves throughput and doubles the chance of a rate-limit error during live judging. We merged triage and decision into **one structured-JSON call** whose fields are ordered like the reasoning (`target → records → checks → decision → evidence → reason`), and kept the supersession check in code by reading the model's own record labels (`superseded_by` chains). The second call is only a repair call.

## 3. Prompt versions

| Version | What changed | Why | Score on 22 practice cases |
|---|---|---|---|
| v1 | System prompt in 5 steps: find the target, rank authority, check every rule, decide, cite. Explicit citation rules per decision type. Schema with record labels and rule checks. | First version, built from the design review. | _pending: needs a run with the real model_ |
| v2 | Two new record labels: `amended` (partly changed, stays in force) and `retracted` (a withdrawn correction; the earlier record stays active). Every rule gets its own check, failing ones included. `ineligible` cites the failing check with the fewest ids. `insufficient_info` for a missing fact cites only the policy. A backlog recorded as cleared is not active. The records list must include the document that replaces a cited one. The repair prompt repeats "smallest set, never pad". | Gemini's checkpoint 1 review (section 6). | Fake model 100 / 100, rule engine 93.9 / 100. _Real model pending: needs a run with the key._ |
| v3 | OR rules spelled out (one branch passes = pass; known branches fail and one is missing = missing, not fail). A case with no final policy cites the one document that shows the gap, so evidence is never empty. The records list must cover every id used in checks or evidence. | Gemini's second checkpoint 1 review (section 7). | Fake model 100 / 100, rule engine 93.9 / 100, demo case full marks. _Real model pending._ |
| v4 | OR rules now cover conflicts too and cite only the passing branch. Drafts may be cited only in the no-final-policy case. A withdrawn correction: cite the policy + the original record that stands. A check's ids include the original record when a correction only makes sense with it. | Gemini's third checkpoint 1 review (section 8). | Fake model 100 / 100, rule engine 93.9 / 100, demo case full marks. _Real model pending._ |

Scores use the official formula: 40 for the decision + 120 × matching ÷ (submitted + expected) for evidence, best match over accepted sets, invalid answer = 0.

## 4. What has been tested without the model

| Test | Result |
|---|---|
| Rule engine alone (`DRY_RUN=1`), 22 practice cases | 93.9 / 100 average, 20/22 decisions right, 0 invalid. Misses the compound rule (pc13) and the date rule (pc18), as expected. It was tuned on our own phrasing, so this is a floor check of the fallback, not a real score. |
| Official demo case (D1, D3, D5) | eligible, D1 D3 D5 (full marks) in dry run |
| Fake model: messy ids ("DOC-23", "D99", duplicates, 7 ids, a superseded id) | guardrail mapped, dropped and capped; 100 / 100 on all cases |
| Fake model: invalid decision then a good answer | one repair call, then a valid answer |
| Fake model: HTTP 429, non-JSON reply | fell back to the rule engine, still valid JSON |
| Fake model: no reply within the timeout | second model tried, valid answer in 3 s |
| Unusual request shapes (map, strings, wrapped body, numeric ids, `docs`/`content`) | all answered correctly, ids returned as sent |

## 5. Gemini review checkpoints

Gemini is called only at these 4 points (`node scripts/gemini-review.mjs reviews/milestone-N.md`):

1. Pipeline complete: `reviews/milestone-1.md` (prepared 18 Dec, refreshed with v3 code). Three reviews received 18 Dec; see sections 6, 7 and 8.
2. Practice-case failures (cases below 0.90 evidence F1): `reviews/milestone-2.md` (prepared 19 Dec from the live run).
3. Prompt rewrite (old vs new prompt + failure diff): _not reached yet_
4. Pre-deploy audit (JSON schema, id validation, no secrets): _not reached yet_

## 6. Checkpoint 1 feedback from Gemini (18 Dec) and what we did

| Gemini's point | Our judgment | Change |
|---|---|---|
| The guardrail swapped any "superseded" record for its replacement, but a partial addendum leaves most of the old record in force. | Agreed. | New `amended` label; only fully `superseded` records are swapped or dropped. |
| A withdrawn correction was not modelled, so the chain could follow it. | Agreed. | New `retracted` label; chains stop at retracted, draft or unofficial records and at cycles. |
| Guardrail edits were invisible, so we could not tell a good prompt from a lucky guardrail. | Agreed. | Every guardrail change is counted (`guardMutations`) and shown in the UI, logs and eval totals. |
| The repair call should restate "smallest proving set". | Agreed. | Repair prompt now says 1 to 4 ids usually, never more than 5, no ids "to be safe". |
| `insufficient_info`: for a missing fact cite the policy only; for a conflict cite policy + the conflicting records. | Agreed. | Prompt and guardrail minimality rule follow this. |
| With two disqualifiers, cite the cheaper one. | Agreed. | Model lists every rule as a check; guardrail keeps the failing check with the fewest ids. |
| Cleared backlogs and records that skip noise were ambiguous. | Agreed. | Prompt says cleared backlogs are not active; records list must include replacing documents. |
| Thinking budget 1024–2048, lower on retry. | Agreed. | 2048 on the main call, 512 at most on repair and on the lite fallback model. |
| Id collisions when mapping "DOC-23" to "D23". | Already handled. | Numeric mapping only when every id shares one prefix and digits don't collide; tests pass. |
| Dropping draft/unofficial records from evidence. | Kept as is. | Dropped only when more than one id is cited, so the answer is never empty. |
| One call vs two. | Gemini: acceptable for the 10 requests/minute free tier. | Kept one call + one repair call. |

Re-run after v2: fake-model modes (good, messy ids, v2 labels) all 100 / 100 with 0 invalid; rule engine 93.9 / 100; hand-made guardrail tests for partial corrections, full swaps, retracted chains, self-loops and cheapest disqualifier all pass.

## 7. Second checkpoint 1 review from Gemini (18 Dec) and what we did

Gemini reviewed the same bundle again. Its first two points (blind swap of partly changed records, retracted chains) were read off the v1 code in the bundle and were already fixed in v2, so we refreshed the bundle to hold the current code.

| Gemini's point | Our judgment | Change |
|---|---|---|
| Two cited drafts could both be dropped, leaving evidence empty. | Agreed, still a real bug in v2. | Drafts, rumours and retracted records are dropped only when an authoritative document stays in the evidence. |
| "indeterminate" or "incomplete" was read as ineligible. | Agreed, real bug. | These and "pending" now map to insufficient_info; only "inelig..." and "not eligible" map to ineligible. |
| A request wrapped as `{ case: { id, ... } }` lost its case id. | Agreed, real bug. | The wrapper key is removed after unwrapping. |
| OR rules: "X fails and Y missing" is often marked ineligible by mistake. | Agreed. | Prompt v3 spells out OR-rule outcomes. |
| No final policy at all (only a draft). | Agreed. | Prompt v3: cite the one document that shows the gap. |
| Records list may skip a document that is later cited. | Agreed. | Records description now covers every id in checks or evidence. |
| Cross-check the decision against the rule checks. | Agreed to measure first. | Mismatches are logged and counted in test runs, not auto-changed. |
| Thinking budget: compare 1024 with 2048; keep retries small. | Agreed. | `npm run check -- --thinking 1024` runs the practice cases at another budget; test output now shows the slowest-95% time and lists cases below full marks. Repair stays at 512. |
| Raise maxDuration to 300 on Vercel. | Not taken. | 60 s with a 52 s budget is safer against the grader's own timeout. |
| Pay for a higher Gemini tier. | Not taken. | The entry stays on the free tier. |

Re-run after v3: fake-model modes (good, messy ids, v2 labels) all 100 / 100 with 0 invalid; rule engine 93.9 / 100; demo case eligible D1 D3 D5; hand-made tests for the three bug fixes pass.

## 8. Third checkpoint 1 review from Gemini (18 Dec) and what we did

| Gemini's point | Our judgment | Change |
|---|---|---|
| Check ids were not read through the supersession chains, so a swapped id could be pruned or the cheapest-disqualifier rule could miss. | Agreed, real bug. | Check ids now go through the same chains as the evidence. |
| An original record needed by a partial ("subtract 0.5") correction could be pruned as pass-only. | Agreed. | Such "amended" originals are never pruned; prompt v4 asks the model to put both in the check. |
| "irrelevant" records were not treated as weak. | Agreed. | Dropped like drafts, and chains stop at them. |
| "Never cite drafts" clashed with the no-final-policy rule. | Agreed. | Wording now makes the exception explicit. |
| OR rules did not say what to do with a conflicting branch. | Agreed. | Prompt v4 covers pass, fail, conflict and missing branches. |
| Withdrawn correction: which ids to cite was unclear. | Agreed. | Cite the policy + the original that stands (matches our practice case). |
| Unknown document-list key gave an empty packet. | Agreed. | Falls back to the first non-empty array; more key names added. |
| A person's name in a "name" field could be taken as the id. | Agreed. | More id keys come first; "name" counts only when it looks like an id. |
| A header line in a one-string packet became a fake document. | Agreed. | Dropped when every later chunk starts with an id. |
| "CGPA 7" could be read as id D7. | Agreed, real bug. | Number matching needs id-shaped text with an id word in front. |
| Normalize the rule-engine fallback's decision. | Agreed (defensive). | Done. |
| Strip debug fields from the public endpoint. | Already done. | `/api/context-war` returns exactly `{ decision, evidence }`. |

Re-run after v4: fake-model modes (good, v2 labels, messy ids, bad then good) 100 / 100 with 0 invalid; rate-limited and garbage replies fall back to the rule engine at 93.9 / 100 with 0 invalid; demo case eligible D1 D3 D5; hand-made tests for every fix pass.

## 9. First run with the real model (18 Dec, owner's PC) and what we fixed

Result: 93.4 / 100, 20 / 22 decisions right, 0 invalid, but only 10 of 22 cases were answered by Gemini. The other 12 fell back to the rule engine, so this was not a real-model score.

| Problem found | Change |
|---|---|
| The key did not start with "AIza", so the app treated it as an OpenAI key and fell back silently. | `GEMINI_API_KEY` now always means Gemini; any unrecognised key defaults to Gemini unless `LLM_BASE_URL` is set. |
| `gemini-2.5-flash` was retired (HTTP 404). | Default model is now `gemini-flash-latest` with `gemini-flash-lite-latest` as fallback; on a 404 the app asks the API which Flash models the key can use, skips dead models and remembers the one that answered. |
| Many cases hit 503 "high demand". | On 503 or 429 the app waits (2 s, then 5 s, or Google's own retry hint) and retries the same model before trying the next one. A long retry hint means the quota is used up, so it moves to the next model at once. |
| A fallback could look like a pass. | Test output now says how many cases Gemini answered and how many used the rule engine, with a warning and the first model error. |

Model misses to look at once a full real-model run is in: pc18 (deadline date), pc13 (compound rule), pc14 (missed one record), pc04 (one extra id).

## 10. Live deploy check (19 Dec)

Deployed on Vercel. First live test of the demo case with the key: correct (eligible, D1 D3 D5), but it took 43 s because `gemini-flash-latest` answered 503 "high demand" twice and then timed out before `gemini-flash-lite-latest` answered. Change: lite is now tried first, a busy model hands over to the next model at once instead of waiting, and the per-call timeout is 20 s, so a slow model can't use up the grader's time.

## 11. Full real-model run on the live site (19 Dec)

All 23 cases (demo + 22 practice) run from the page's "Run all practice cases" button against the deployed app with prompt v4 and `gemini-flash-lite-latest`:

- **94.2 / 100 average, 21 / 23 decisions right, 0 invalid answers.**
- Gemini answered 21 of 23 cases in about 3 s each; 2 cases fell back to the rule engine after Gemini timed out (pc12 still scored 100, pc18 scored 30).
- Model misses: pc04 (cited one extra record, 88) and pc07 (equal-authority conflict read as ineligible, 48).

These three cases are the input for review checkpoint 2 (`reviews/milestone-2.md`).
