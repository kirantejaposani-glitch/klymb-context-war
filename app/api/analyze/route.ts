import { analyze } from "@/lib/pipeline";
import { normalizeRequest } from "@/lib/normalize";
import { CORS, readBody } from "@/lib/http";
import { ATTR, flushTraces, withSpan } from "@/lib/tracing";
import { PROMPT_VERSION } from "@/lib/prompt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Same pipeline as /api/context-war, but returns the full trace for the UI. */
export async function POST(req: Request) {
  const c = normalizeRequest(await readBody(req));
  const a = await withSpan(
    "context-war.case",
    "CHAIN",
    { [ATTR.input]: JSON.stringify({ case_id: c.caseId, question: c.question, documents: c.docs.length }), "context_war.endpoint": "analyze" },
    () => analyze(c),
    (r) => JSON.stringify({ decision: r.decision, evidence: r.evidence, engine: r.engine })
  );
  await flushTraces();
  return Response.json(
    { caseId: c.caseId, question: c.question, docs: c.docs.map((d) => ({ id: d.id, text: d.text })), promptVersion: PROMPT_VERSION, ...a },
    { headers: CORS }
  );
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
