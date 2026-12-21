# Context War: placement eligibility agent

Built for **Klymb Vibe Code, Problem 1: Context War**, and entered in **Future AGI Hacks** with Future AGI tracing (traceAI) and evals (ai-evaluation) added: see [Future AGI](#future-agi-tracing-and-evals).

A fictional campus placement office gets a question ("Is Asha eligible for the Nexa drive?") and about 30 short, messy records: final policies and their drafts, addenda, student records, official corrections (some later withdrawn), emails, chat rumours and unrelated noise. The agent decides `eligible`, `ineligible` or `insufficient_info` and cites the **smallest set of records that proves the answer** (1 to 5 ids).

- Live app: https://klymb-context-war-delta.vercel.app (API: `POST https://klymb-context-war-delta.vercel.app/api/context-war`)
- Deployed commit: `f32eaa7` on `main` (Vercel deploys every push; later commits change documentation only)

## API

`POST /api/context-war`

```json
{
  "case_id": "demo-1",
  "question": "Is Asha eligible for the Nexa placement drive?",
  "documents": [
    { "id": "D1", "text": "Placement Office - FINAL policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs." },
    { "id": "D2", "text": "DRAFT policy for Nexa: CGPA of at least 7.5." }
  ]
}
```

Response (always valid JSON, exactly these two fields):

```json
{ "decision": "eligible", "evidence": ["D1", "D3", "D5"] }
```

The official field names were not published, so the endpoint also accepts `caseId`/`id`, `query`, `docs`/`records`, documents as `{id,text}`, `{doc_id,content,...}`, a map `{ "D1": "text" }`, strings like `"D1: text"`, numeric ids, and a wrapped body (`{ "input": {...} }`). Ids are returned exactly as sent (same type).

`POST /api/analyze` takes the same body and also returns the rule checks, record labels and guardrail notes. The web page uses it.

## How it works

```
request ─► normalise (any input shape, exact ids kept)
        ─► ONE model call (structured JSON):
             label relevant records (active / superseded / draft / unofficial)
             check every rule of the governing policy (pass / fail / missing / conflict)
             decide (proven fail ► ineligible; else missing or conflict ► insufficient_info; else eligible)
             cite the minimal proof using explicit citation rules
        ─► code guardrail:
             map reformatted ids back ("DOC-04" ► "D4"), drop unknown ids, dedupe, cap at 5
             follow supersession chains the model declared; never cite a superseded record, draft or rumour
             one repair call if the decision or evidence is unusable
        ─► fallback: if the model is rate-limited, times out or fails twice, a rule-based engine answers
```

- One model call per case (two at most), because the free Gemini tier allows about 10 requests a minute. The default model is `gemini-flash-lite-latest` (fast, rarely overloaded on the free tier), then `gemini-flash-latest`; if Google retires a model (HTTP 404) the app asks the API which Flash models the key can use. When a model is busy (503) or rate-limited (429) the app moves straight to the next model, waits and retries on the last one, and only then uses the rule engine. Total time budget 52 s (`maxDuration = 60`).
- The page shows a **context diff**: cited proof, records that are true but not needed, and records that were superseded or ignored (struck through, with what replaced them).

## Future AGI: tracing and evals

**Tracing (traceAI).** `lib/tracing.ts` uses `@traceai/fi-core` to send OpenTelemetry spans to Future AGI Observe:

- `context-war.case` (CHAIN): one per API request, with the question in and `{ decision, evidence }` out.
- `gemini.generate` (LLM): one per model call inside it, with the model name, prompt, raw JSON reply, token counts, errors and retries.

Tracing is **off unless `FI_API_KEY` and `FI_SECRET_KEY` are both set**, so the app behaves the same without them. Spans are flushed before each serverless response returns.

**Evals (ai-evaluation).** `scripts/fi_eval.py` sends a small sample of practice cases (6 by default) to the app and scores each answer with Future AGI's local metrics (no API key needed):

| eval | ai-evaluation metric | checks |
|---|---|---|
| valid_output | `json_schema` | reply is exactly `{decision, evidence}` with 1 to 5 ids |
| decision | `equals` | decision matches the answer key |
| evidence | `contains_all` | every id of the minimal proof is cited |

It also prints the official Klymb score and writes `eval-results/fi-eval.json`.

```bash
pip install -r scripts/requirements-eval.txt
python scripts/fi_eval.py                                 # live app, 6 cases
python scripts/fi_eval.py http://localhost:3000 --n 22    # local app, all 22 cases
```

## Environment variables

| variable | needed | what it does |
|---|---|---|
| `GEMINI_API_KEY` | yes, for the model | free Google AI Studio key; without it the rule engine answers |
| `FI_API_KEY`, `FI_SECRET_KEY` | for tracing | Future AGI keys (free Developer plan, no card); both turn tracing on |
| `FI_PROJECT_NAME` | no | Observe project name, default `context-war` |
| `LLM_*`, `DRY_RUN` | no | see `.env.example` |

## Run it locally

1. Install Node.js 20 or newer.
2. `npm install`
3. Copy `.env.example` to `.env.local` and put your key after `GEMINI_API_KEY=` (free key from Google AI Studio, no card). Without a key the app runs on the rule engine only. To see traces in Future AGI, also fill in `FI_API_KEY` and `FI_SECRET_KEY`.
4. `npm run dev` and open http://localhost:3000

## Test it

- `npm run check` builds the app, runs all 22 practice cases with the official scoring formula and writes `eval-results/latest.txt`.
- `npm run eval -- https://your-app.vercel.app` scores a deployed copy.
- `cases/practice.json` holds the practice cases (made with `scripts/gen_cases.py`); `cases/demo.json` is the official demo case.
- `npm run mock-llm` starts a fake model used to test the guardrail, repair and fallback paths without a key.

## Deploy (Vercel)

Import the GitHub repo in Vercel, add the environment variable `GEMINI_API_KEY` (and `FI_API_KEY` + `FI_SECRET_KEY` for tracing), deploy. No other settings are needed.

## Submission checklist (what Klymb asks for)

1. A public GitHub repo with the full source (this folder, without `node_modules`, `.next` or any `.env` file).
2. A live URL (Vercel works: see Deploy above). Fill in "Live app" and "Deployed commit" at the top of this file.
3. Inputs and outputs documented: see API above.
4. `PROMPTS.md`: the AI-usage log, already in this folder.
5. Pre-built work disclosed: see Disclosure below.

The API key is set only as an environment variable in Vercel; it is never in the repo.

## Disclosure

Everything here was written during the hackathon (18-20 Dec 2026) with AI help (Claude for the build, Gemini for design reviews). No pre-built code was reused. The AI-usage log is in [PROMPTS.md](PROMPTS.md).

For Future AGI Hacks, this existing project was reused as is; on 21 Dec 2026 only the Future AGI tracing (`lib/tracing.ts` and the span calls in `lib/llm.ts` and the API routes) and the eval script (`scripts/fi_eval.py`) were added.
