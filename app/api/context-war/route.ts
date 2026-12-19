import { analyze } from "@/lib/pipeline";
import { normalizeRequest } from "@/lib/normalize";
import { CORS, readBody } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Official endpoint: returns exactly { decision, evidence }. */
export async function POST(req: Request) {
  const body = await readBody(req);
  const c = normalizeRequest(body);
  const a = await analyze(c);
  console.log(JSON.stringify({ case: c.caseId, docs: c.docs.length, decision: a.decision, evidence: a.evidence, engine: a.engine, calls: a.calls, guardMutations: a.guardMutations, ms: a.ms, notes: a.notes }));
  return Response.json({ decision: a.decision, evidence: a.evidence }, { headers: CORS });
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function GET() {
  return Response.json(
    {
      endpoint: "POST /api/context-war",
      body: { case_id: "demo-1", question: "Is Asha eligible for the Nexa placement drive?", documents: [{ id: "D1", text: "..." }] },
      returns: { decision: "eligible | ineligible | insufficient_info", evidence: ["D1", "D3", "D5"] },
    },
    { headers: CORS }
  );
}
